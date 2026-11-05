// Container entrypoint. Modes:
//   selftest | selftest-offline   security-boundary checks only
//   investigate                   read-only analysis of the snapshot read from stdin; prints one output frame
//   agent                         implementation loop on the snapshot read from stdin; prints one output frame
//   verify | verify-red | verify-green   one verification step on the tree read from stdin; the EXIT CODE is the result
// Fails closed: unknown mode, invalid task, wrong key/gateway configuration or any thrown error exits non-zero. Logs go to stderr;
// stdout carries only the final frame (or a display-only step line), so nothing else can be mistaken for a result.

import fs from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { validateTask } from "./lib/task.mjs";
import { runAll } from "./lib/cmd.mjs";
import { runSelftest } from "./selftest.mjs";
import { runAgent, runInvestigation, claudeEnv, smokeModel, OUTPUT_FILES } from "./agent-loop.mjs";
import { git } from "./lib/changeSet.mjs";
import { buildIndex } from "./lib/archIndex.mjs";
import { frame } from "./lib/frame.mjs";
import { runVerification, TEST_IDENTITY, checkRunnerStatus, proveIsolation } from "./lib/verifyRunner.mjs";
import { initSnapshotRepo } from "./lib/snapshotRepo.mjs";
import { PLACEHOLDER_KEY } from "./proxy/model-gateway.mjs";

const WORK = "/work/repo", OUT = "/out", ARCH = "/work/arch/index.json";
const log = (...a) => console.error("[agent]", ...a);
const die = (m, code = 2) => { log(m); process.exit(code); };

function loadTask(p = "/task/task.json") {
  const v = validateTask(JSON.parse(fs.readFileSync(p, "utf8")));
  if (!v.ok) die(`invalid task: ${v.errors.join("; ")}`);
  return v.task;
}
function extractStdinTar() {
  fs.mkdirSync(WORK, { recursive: true });
  const r = spawnSync("tar", ["-x", "-C", WORK, "--no-same-owner", "--no-same-permissions"], { stdio: ["inherit", "inherit", "inherit"] });
  if (r.status !== 0) die("could not extract the source snapshot");
}
function ensureCacheDir() { try { fs.mkdirSync("/tmp/nm-cache", { recursive: true }); } catch { /* best effort */ } }
/** Verification: ALL agent-authored bytes are handled by the unprivileged test user; the root runner only supervises. */
function stageTreeAsTestUser() {
  const as = { uid: TEST_IDENTITY.uid, gid: TEST_IDENTITY.gid };
  for (const [cmd, args, opts] of [["mkdir", ["-p", WORK, "/tmp/nm-cache"], {}], ["tar", ["-x", "-C", WORK, "--no-same-owner", "--no-same-permissions"], { stdio: ["inherit", "inherit", "inherit"] }]]) {
    const r = spawnSync(cmd, args, { ...opts, ...as });
    if (r.status !== 0) die(`could not stage the tree as the test user (${cmd})`);
  }
  // The tree becomes a one-commit repository BEFORE node_modules is linked in (so it is not part of it): the repository's own tests need a checkout.
  try { initSnapshotRepo({ dir: WORK, as }); } catch (e) { die(e.message); }
  const r = spawnSync("ln", ["-s", "/opt/deps/node_modules", `${WORK}/node_modules`], as);
  if (r.status !== 0) die("could not stage the tree as the test user (ln)");
}
function installDeps() {
  if (fs.existsSync("/opt/deps/node_modules")) execFileSync("cp", ["-a", "/opt/deps/node_modules", `${WORK}/node_modules`]);
}
function freshRepo() {
  const id = ["-c", "user.name=agent", "-c", "user.email=agent@invalid"];
  git(["init", "-q", "-b", "base"], { cwd: WORK }); git([...id, "add", "-A"], { cwd: WORK }); git([...id, "commit", "-q", "-m", "snapshot"], { cwd: WORK });
}
function requireGateway() {
  if (process.env.ANTHROPIC_API_KEY !== PLACEHOLDER_KEY) die("the sandbox must hold only the gateway placeholder key");
  if (!/^http:\/\/agentgw-[a-z0-9-]+:3128$/.test(process.env.ANTHROPIC_BASE_URL ?? "")) die("no model gateway configured");
}
function stageTree() {
  ensureCacheDir(); extractStdinTar(); installDeps(); freshRepo();
  fs.mkdirSync("/work/arch", { recursive: true });
  const index = buildIndex({ root: WORK });
  fs.writeFileSync(ARCH, JSON.stringify(index));
  process.env.ARCH_ROOT = WORK; process.env.ARCH_INDEX = ARCH;
  return index;
}
function hardDeadline(task) { const t = setTimeout(() => die("hard deadline reached", 124), (task.timeout_minutes + 3) * 60_000); return t; }
function emit(result) {
  const files = {};
  for (const n of OUTPUT_FILES) { try { files[n] = fs.readFileSync(`${OUT}/${n}`); } catch { /* not produced */ } }
  process.stdout.write(frame(files) + "\n");
  process.exit(result.status === "passed" ? 0 : 1);
}

const mode = process.argv[2];
try {
  if (mode === "selftest") {
    const r = await runSelftest({ offline: false });
    console.log(JSON.stringify(r, null, 2));
    process.exit(r.ok ? 0 : 3);
  } else if (mode === "model-smoke") {
    // one tiny model call through the gateway with the real CLI and the real flags; used by the credential-free end-to-end check
    requireGateway(); fs.mkdirSync("/tmp/smoke", { recursive: true });
    const s = await smokeModel({ env: claudeEnv({ baseUrl: process.env.ANTHROPIC_BASE_URL, placeholderKey: PLACEHOLDER_KEY }), cwd: "/tmp/smoke" });
    const checks = [{ name: "the Claude CLI answered through the gateway (exit 0, no API error)", ok: s.ok, detail: s.diagnosis ? `${s.diagnosis.category}: ${s.diagnosis.excerpt}` : "" }, { name: "the CLI's usage/cost output is parseable", ok: s.usage_parsed }, { name: "the reply was received", ok: s.reply_ok }];
    console.log(JSON.stringify({ ok: checks.every((c) => c.ok), checks, diagnosis: s.diagnosis })); process.exit(checks.every((c) => c.ok) ? 0 : 1);
  } else if (mode === "runtime-probe") {
    const r = spawnSync(process.execPath, ["/opt/agent/runtime-probe.mjs"], { encoding: "utf8", timeout: 120_000 }); process.stdout.write(r.stdout ?? ""); process.exit(r.status ?? 3);
  } else if (mode === "runtime-probe-offline") {
    const rs = checkRunnerStatus(fs.readFileSync("/proc/self/status", "utf8"), { uid: process.getuid() });
    const iso = rs.ok ? proveIsolation({ identity: TEST_IDENTITY }) : { ok: false };
    if (!iso.ok) { console.log(JSON.stringify({ checks: [{ name: "runner/test-user separation proven before probing", ok: false }] })); process.exit(3); }
    const r = spawnSync(process.execPath, ["/opt/agent/runtime-probe.mjs"], { uid: TEST_IDENTITY.uid, gid: TEST_IDENTITY.gid, encoding: "utf8", timeout: 120_000, env: { PATH: process.env.PATH, HOME: "/tmp" } });
    process.stdout.write(r.stdout ?? ""); process.exit(r.status ?? 3);
  } else if (mode === "selftest-offline") {
    // verification-shaped container: prove the runner/test-user separation, then run the boundary checks FROM the test user's side
    const checks = [];
    const rs = checkRunnerStatus(fs.readFileSync("/proc/self/status", "utf8"), { uid: process.getuid() });
    checks.push({ name: "runner is root with exactly SETUID+SETGID+KILL, no-new-privileges and seccomp", ok: rs.ok });
    const iso = rs.ok ? proveIsolation({ identity: TEST_IDENTITY }) : { ok: false, checks: [] };
    checks.push(...iso.checks.map((c) => ({ name: `isolation: ${c.name}`, ok: c.ok })), { name: "isolation of the test user from the runner is proven", ok: iso.ok });
    if (iso.ok) {
      const c = spawnSync(process.execPath, ["/opt/agent/selftest-child.mjs"], { uid: TEST_IDENTITY.uid, gid: TEST_IDENTITY.gid, encoding: "utf8", timeout: 60_000, env: { PATH: process.env.PATH, HOME: "/tmp" } });
      try { checks.push(...JSON.parse(c.stdout).checks); } catch { checks.push({ name: "boundary checks as the test user ran", ok: false }); }
    }
    const ok = checks.length > 0 && checks.every((x) => x.ok);
    console.log(JSON.stringify({ ok, checks }, null, 2));
    process.exit(ok ? 0 : 3);
  } else if (mode === "investigate" || mode === "agent") {
    const task = loadTask(); requireGateway(); hardDeadline(task);
    const index = stageTree();
    const env = claudeEnv({ baseUrl: process.env.ANTHROPIC_BASE_URL, placeholderKey: PLACEHOLDER_KEY });
    const systemPrompt = fs.readFileSync(mode === "investigate" ? "/opt/agent/prompt-investigate.md" : "/opt/agent/prompt.md", "utf8");
    if (mode === "investigate") {
      const sourceSha = process.env.AGENT_SOURCE_SHA ?? "";
      if (!/^[0-9a-f]{40}$/.test(sourceSha)) die("AGENT_SOURCE_SHA missing or malformed");
      emit(await runInvestigation({ task, repoDir: WORK, outDir: OUT, index, root: WORK, sourceSha, env, systemPrompt }));
    } else {
      let planText = ""; try { planText = fs.readFileSync("/task/plan.md", "utf8").slice(0, 12000); } catch { /* no investigation attached */ }
      emit(await runAgent({ task, repoDir: WORK, outDir: OUT, env, systemPrompt, planText }));
    }
  } else if (["verify", "verify-required", "verify-red", "verify-green"].includes(mode)) {
    const task = loadTask(); hardDeadline(task);
    const nonce = process.env.AGENT_NONCE ?? ""; delete process.env.AGENT_NONCE;
    if (!/^[0-9a-f]{32}$/.test(nonce)) die("AGENT_NONCE missing or malformed");
    stageTreeAsTestUser();
    const res = await runVerification({ mode, task, workDir: WORK, identity: TEST_IDENTITY, enforce: true });
    console.log(`VERDICT:${nonce}:${Buffer.from(JSON.stringify(res)).toString("base64")}`);   // only this process can write here
    process.exit(res.ok ? 0 : 1);
  } else die(`unknown mode ${JSON.stringify(mode)}`);
} catch (e) { die(`fatal: ${e?.message ?? e}`); }
