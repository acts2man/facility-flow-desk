// Secure launcher core. Fails closed at every step; there is no flag that skips the sandbox, the proxy, the self-test or the
// secret scan. `run` is injected (tests pass a fake), so the whole sequence is testable without Docker.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { validateTask } from "../../../infra/agent/lib/task.mjs";
import { resolveCommit, scanSnapshot, archiveTar } from "./snapshot.mjs";
import { agentArgs, selftestArgs, proxyArgs, internalNetworkArgs, assertHardened, assertProxyHardened } from "./dockerArgs.mjs";
import { checkOutDir } from "./outputCheck.mjs";
import { text } from "./exec.mjs";

export const IMAGE = "care-hub-agent:v1";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function loadTaskFile(file) {
  let raw; try { raw = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { throw new Error(`task file unreadable: ${e.message}`); }
  const v = validateTask(raw);
  if (!v.ok) throw new Error(`invalid task:\n- ${v.errors.join("\n- ")}`);
  return { raw: fs.readFileSync(file), task: v.task };
}

export async function launch({ repoRoot, taskFile, ref = "origin/main", env = process.env, run, log = console.log, runsDir = path.join(os.tmpdir(), "care-hub-agent"), waitMs = 15000 }) {
  const must = (r, what) => { if (r.code !== 0) throw new Error(`${what} failed: ${text(r.stderr).trim().slice(0, 300)}`); return r; };
  if (!env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set (use a spend-capped key made for this agent)");
  const { raw, task } = loadTaskFile(taskFile);
  must(run("docker", ["version", "--format", "{{.Server.Version}}"]), "Docker daemon check (is Docker running?)");
  must(run("docker", ["image", "inspect", IMAGE]), `image ${IMAGE} not found (run build-image first)`);

  const sha = resolveCommit(repoRoot, ref);
  const findings = scanSnapshot(repoRoot, sha);
  if (findings.length) throw new Error(`snapshot secret scan failed (${findings.length} finding(s)): ` + findings.slice(0, 10).map((f) => `${f.path} [${f.label}]`).join(", "));

  const id = `${task.id}-${crypto.randomBytes(4).toString("hex")}`;
  const runDir = path.join(runsDir, id), outDir = path.join(runDir, "out");
  fs.mkdirSync(outDir, { recursive: true, mode: 0o777 }); fs.chmodSync(outDir, 0o777);
  const taskCopy = path.join(runDir, "task.json"); fs.writeFileSync(taskCopy, raw, { mode: 0o644 });
  fs.writeFileSync(path.join(runDir, "meta.json"), JSON.stringify({ schema_version: 1, task_id: task.id, source_sha: sha, task_sha256: crypto.createHash("sha256").update(raw).digest("hex") }, null, 2));

  const net = `agentnet-${id}`, proxy = `agentproxy-${id}`;
  const proxyUrl = `http://${proxy}:3128`;
  const created = [];
  try {
    must(run("docker", internalNetworkArgs(net)), "internal network"); created.push(["network", net]);
    const pa = proxyArgs({ name: proxy, image: IMAGE, network: net }); assertProxyHardened(pa);
    must(run("docker", pa), "egress proxy"); created.push(["proxy", proxy]);
    must(run("docker", ["network", "connect", "bridge", proxy]), "proxy outbound network");
    await sleep(Math.min(waitMs, 1500));

    const st = selftestArgs({ name: `agentself-${id}`, image: IMAGE, network: net, proxyUrl }); assertHardened(st, { kind: "selftest" });
    const self = run("docker", st);
    if (self.code !== 0) throw new Error("security self-test FAILED, refusing to run the agent:\n" + text(self.stdout).slice(0, 3000));
    log("self-test passed");

    const aa = agentArgs({ name: `agent-${id}`, image: IMAGE, network: net, proxyUrl, outDir, taskFile: taskCopy }); assertHardened(aa, { kind: "agent" });
    const tar = archiveTar(repoRoot, sha);
    const res = run("docker", aa, { input: tar, env: { PATH: env.PATH, ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY, DOCKER_HOST: env.DOCKER_HOST, HOME: env.HOME }, timeout: (task.timeout_minutes + 5) * 60_000 });
    log(text(res.stdout).trim().split("\n").pop() ?? "");
    const oc = checkOutDir(outDir);
    return { id, runDir, outDir, sha, agentExit: res.code, outputOk: oc.ok, problems: oc.problems };
  } finally {
    for (const [kind, name] of created.reverse()) run("docker", kind === "network" ? ["network", "rm", name] : ["rm", "-f", name]);
  }
}
