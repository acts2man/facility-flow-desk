// Secure launcher core. Fails closed at every step; there is no flag that skips the sandbox, the gateway, the self-test or the secret
// scan. `run` (async) and `runSync` are injected, so the whole sequence is testable without Docker.
//
//   investigate : read-only analysis -> validated report (host re-validates; the container's own check is only feedback)
//   implement   : the agent loop -> patch + ledger, ingested from ONE output frame and written by the host itself
//
// Every container started is registered for cleanup BEFORE it is started. Cleanup runs on success, failure, timeout and on
// SIGINT/SIGTERM/SIGHUP, and removes containers first and the network last.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { validateTask } from "../../../infra/agent/lib/task.mjs";
import { unframe } from "../../../infra/agent/lib/frame.mjs";
import { validateInvestigation, renderInvestigation, investigationCoversTask } from "../../../infra/agent/lib/investigation.mjs";
import { resolveCommit, scanSnapshot, archiveTar, indexForCommit } from "./snapshot.mjs";
import { IMAGE, agentArgs, investigateArgs, selftestArgs, gatewayArgs, internalNetworkArgs, assertHardened } from "./dockerArgs.mjs";
import { containsSecretValue } from "./secretValue.mjs";
import { sanitizeDiagnosis, summarizeGatewayLog } from "../../../infra/agent/lib/modelDiagnostics.mjs";
import { text, dockerEnv, run as runSyncDefault, runAsync } from "./exec.mjs";

export { IMAGE };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const INVESTIGATE_FILES = ["investigation-raw.json", "result.json", "repair-ledger.json"];
const IMPLEMENT_FILES = ["changes.patch", "result.json", "pr-description.md", "test-log.txt", "repair-ledger.json"];

export function loadTaskFile(file) {
  let rawBuf; try { rawBuf = fs.readFileSync(file); JSON.parse(rawBuf.toString("utf8")); } catch (e) { throw new Error(`task file unreadable: ${e.message}`); }
  const v = validateTask(JSON.parse(rawBuf.toString("utf8")));
  if (!v.ok) throw new Error(`invalid task:\n- ${v.errors.join("\n- ")}`);
  return { raw: rawBuf, task: v.task };
}

/**
 * Removes everything a run created, then VERIFIES it is gone. Containers first (they pin the network), network last. Safe to call twice.
 * `problems` lists anything still present afterwards; the caller reports it loudly (a gateway left behind still holds the key in its environment).
 */
export function makeCleanup(runSync, { log = () => {} } = {}) {
  const items = []; let done = false; const problems = [];
  const gone = (kind, name) => { try { return runSync("docker", kind === "network" ? ["network", "inspect", name] : ["inspect", "--type", "container", name]).code !== 0; } catch { return false; } };
  return {
    problems,
    register: (kind, name) => { items.push([kind, name]); },
    run: () => {
      if (done) return problems; done = true;
      const ordered = [...items].reverse();
      for (const [kind, name] of [...ordered.filter(([k]) => k === "container"), ...ordered.filter(([k]) => k === "network")]) {
        let rm = null; try { rm = runSync("docker", kind === "network" ? ["network", "rm", name] : ["rm", "-f", name], { timeout: 30_000 }); } catch (e) { rm = { code: -1, stderr: Buffer.from(String(e.message)) }; }
        if (!gone(kind, name)) { const why = `${kind} ${name} is STILL PRESENT after cleanup (exit ${rm?.code}): ${text(rm?.stderr).trim().slice(0, 120)}`; problems.push(why); log(`CLEANUP FAILED: ${why}`); }
      }
      return problems;
    },
    count: () => items.length,
  };
}

export function installSignalHandlers(cleanup, { exit = process.exit, proc = process } = {}) {
  const h = (sig) => () => { try { cleanup.run(); } finally { exit(sig === "SIGINT" ? 130 : 143); } };
  const hs = ["SIGINT", "SIGTERM", "SIGHUP"].map((s) => [s, h(s)]);
  for (const [s, fn] of hs) proc.once(s, fn);
  return () => { for (const [s, fn] of hs) proc.removeListener(s, fn); };
}

export async function launch({ mode, repoRoot, taskFile, investigationFile = null, ref = "origin/main", env = process.env, run = runAsync, runSync = runSyncDefault, log = console.log, runsDir = path.join(os.tmpdir(), "care-hub-agent"), waitMs = 12000, signals = true, maxRequests = 2000, maxOutputTokens = 32000, maxTotalMb = 64, hardDeadlineMs = null, exit = process.exit }) {
  if (!["investigate", "implement"].includes(mode)) throw new Error(`unknown mode ${mode}`);
  const must = (r, what) => { if (r.code !== 0) throw new Error(`${what} failed: ${text(r.stderr).trim().slice(0, 300)}`); return r; };
  const key = env.ANTHROPIC_API_KEY;
  if (!key) throw new Error("ANTHROPIC_API_KEY is not set (use a spend-capped key made for this agent)");
  const denv = dockerEnv(env);
  const safeRunSync = (c, a, o = {}) => runSync(c, a, { ...o, env: o.env ?? denv });   // cleanup and other sync calls never inherit the key
  const cleanup = makeCleanup(safeRunSync, { log: (m) => console.error(m) });
  const uninstall = signals ? installSignalHandlers(cleanup) : () => {};   // before anything can be started
  let deadline = null;
  try {
  const { raw, task } = loadTaskFile(taskFile);
  must(await run("docker", ["version", "--format", "{{.Server.Version}}"], { env: denv }), "Docker daemon check (is Docker running?)");
  must(await run("docker", ["image", "inspect", IMAGE], { env: denv }), `image ${IMAGE} not found (run build-image first)`);

  const sha = resolveCommit(repoRoot, ref);
  const findings = scanSnapshot(repoRoot, sha);
  if (findings.length) throw new Error(`snapshot secret scan failed (${findings.length} finding(s)): ` + findings.slice(0, 10).map((f) => `${f.path} [${f.label}]`).join(", "));

  // Implementation may only start from a fresh, ready investigation of THIS commit that supports the task's limits.
  let report = null, planText = "";
  if (mode === "implement") {
    if (investigationFile) { try { report = JSON.parse(fs.readFileSync(investigationFile, "utf8")); } catch { throw new Error("investigation file unreadable"); } }
    if (task.require_investigation || report) {
      const c = investigationCoversTask({ report, task, sourceSha: sha });
      if (!c.ok) throw new Error(`investigation gate: ${c.why.join("; ")}`);
      planText = renderInvestigation(report);
    }
  }

  const id = `${task.id}-${crypto.randomBytes(4).toString("hex")}`;
  const runDir = path.join(runsDir, id), outDir = path.join(runDir, "out");
  fs.mkdirSync(outDir, { recursive: true, mode: 0o700 }); fs.chmodSync(runDir, 0o700); fs.chmodSync(outDir, 0o700);
  const taskCopy = path.join(runDir, "task.json"); fs.writeFileSync(taskCopy, raw, { mode: 0o644 });
  let planFile = null;
  if (planText) { planFile = path.join(runDir, "plan.md"); fs.writeFileSync(planFile, planText, { mode: 0o644 }); }
  if (report) fs.writeFileSync(path.join(runDir, "investigation-used.json"), JSON.stringify(report), { mode: 0o600 });
  const meta = { schema_version: 1, mode, task_id: task.id, type: task.type, source_sha: sha, task_sha256: crypto.createHash("sha256").update(raw).digest("hex"), investigation_sha256: report ? crypto.createHash("sha256").update(JSON.stringify(report)).digest("hex") : null, require_investigation: task.require_investigation };
  fs.writeFileSync(path.join(runDir, "meta.json"), JSON.stringify(meta, null, 2), { mode: 0o600 });

  const net = `agentnet-${id}`, gw = `agentgw-${id}`;
  const ra = { runRoot: runsDir };
  // Hard wall-clock limit for the WHOLE run (builds, self-test, model work): on expiry everything is removed and the process exits 124.
  deadline = hardDeadlineMs ? setTimeout(() => { try { cleanup.run(); } finally { exit(124); } }, hardDeadlineMs) : null;
    cleanup.register("network", net);
    must(await run("docker", internalNetworkArgs(net), { env: denv }), "internal network");

    // The gateway is the only holder of the real key, and the only start that receives it.
    const ga = gatewayArgs({ name: gw, network: net, maxRequests, maxOutputTokens, maxTotalMb, lifetimeS: hardDeadlineMs ? Math.min(1800, Math.ceil(hardDeadlineMs / 1000) + 300) : 1800 }); assertHardened(ga, { kind: "gateway", ...ra });
    cleanup.register("container", gw);
    must(await run("docker", ga, { env: { ...denv, ANTHROPIC_API_KEY: key } }), "model gateway");
    must(await run("docker", ["network", "connect", "bridge", gw], { env: denv }), "gateway outbound network");
    let ready = false;
    for (let t = 0; t < Math.max(1, Math.ceil(waitMs / 500)); t++) { const l = await run("docker", ["logs", gw], { env: denv }); if (/"event":"listening"/.test(text(l.stdout) + text(l.stderr))) { ready = true; break; } await sleep(Math.min(500, waitMs)); }
    if (!ready) throw new Error("model gateway did not start");

    const sName = `agentself-${id}`;
    const st = selftestArgs({ name: sName, network: net, gateway: gw, taskFile: taskCopy }); assertHardened(st, { kind: "selftest", ...ra });
    cleanup.register("container", sName);
    const self = await run("docker", st, { env: denv, timeout: 120_000 });
    if (self.code !== 0) throw new Error("security self-test FAILED, refusing to run the agent:\n" + text(self.stdout).slice(0, 3000));
    log("self-test passed");

    const name = `agent-${id}`;
    const args = mode === "investigate" ? investigateArgs({ name, network: net, gateway: gw, taskFile: taskCopy, sourceSha: sha }) : agentArgs({ name, network: net, gateway: gw, taskFile: taskCopy, planFile });
    assertHardened(args, { kind: mode === "investigate" ? "investigate" : "agent", ...ra });
    cleanup.register("container", name);
    const res = await run("docker", args, { input: archiveTar(repoRoot, sha), env: denv, timeout: (task.timeout_minutes + 5) * 60_000 });
    // What did the gateway see? Counts only (it never logs headers, bodies or keys). Collected BEFORE cleanup removes it.
    let gateway = null;
    try { const gl = await run("docker", ["logs", "--tail", "2000", gw], { env: denv, timeout: 30_000 }); gateway = summarizeGatewayLog(`${text(gl.stdout)}\n${text(gl.stderr)}`); fs.writeFileSync(path.join(runDir, "gateway-summary.json"), JSON.stringify(gateway, null, 1), { mode: 0o600 }); } catch { /* diagnostics only */ }
    if (res.timedOut || res.truncated) { cleanup.run(); }
    const fr = unframe(res.stdout, { allowed: mode === "investigate" ? INVESTIGATE_FILES : IMPLEMENT_FILES, required: ["result.json"] });
    const problems = [...fr.problems];
    for (const [n, buf] of Object.entries(fr.files)) if (containsSecretValue(buf, key)) { problems.push(`output ${n} contains the model key`); delete fr.files[n]; }
    for (const [n, buf] of Object.entries(fr.files)) fs.writeFileSync(path.join(outDir, n), buf, { mode: 0o600 });

    let result = null; try { result = JSON.parse(text(fr.files["result.json"] ?? "")); } catch { problems.push("result.json unreadable"); }
    const diagnosis = sanitizeDiagnosis(result?.diagnosis);   // never trust the container's text: re-validated and re-scrubbed here
    if (diagnosis) fs.writeFileSync(path.join(runDir, "diagnosis.json"), JSON.stringify(diagnosis, null, 1), { mode: 0o600 });
    const out = { id, runDir, outDir, sha, agentExit: res.code, timedOut: !!res.timedOut, problems, outputOk: problems.length === 0 && !!result, result, diagnosis, gateway };

    if (mode === "investigate" && result?.status === "passed" && fr.files["investigation-raw.json"]) {
      const idx = await indexForCommit(repoRoot, sha);
      try {
        const v = validateInvestigation({ raw: JSON.parse(text(fr.files["investigation-raw.json"])), task, index: idx.index, root: idx.root, sourceSha: sha });
        if (!v.ok) { out.outputOk = false; out.problems.push(...v.errors.map((e) => `investigation invalid: ${e}`)); }
        else {
          fs.writeFileSync(path.join(runDir, "investigation.json"), JSON.stringify(v.report, null, 2));
          fs.writeFileSync(path.join(runDir, "investigation.md"), renderInvestigation(v.report));
          out.report = v.report;
        }
      } finally { idx.cleanup(); }
    } else if (mode === "investigate") out.outputOk = false;
    return out;
  } finally {
    if (deadline) clearTimeout(deadline); uninstall(); const left = cleanup.run(); if (left.length) console.error(`CLEANUP INCOMPLETE (${left.length}): run "node scripts/agent/cleanup.mjs --yes" and delete this machine.`);
  }
}
