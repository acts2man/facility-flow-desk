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
import { runAgent, runInvestigation, claudeEnv, OUTPUT_FILES } from "./agent-loop.mjs";
import { git } from "./lib/changeSet.mjs";
import { buildIndex } from "./lib/archIndex.mjs";
import { frame } from "./lib/frame.mjs";
import { runRegression, isRed, isGreen } from "./lib/vitestJson.mjs";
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
  extractStdinTar(); installDeps(); freshRepo();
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
  if (mode === "selftest" || mode === "selftest-offline") {
    const r = await runSelftest({ offline: mode === "selftest-offline" });
    console.log(JSON.stringify(r, null, 2));
    process.exit(r.ok ? 0 : 3);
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
  } else if (mode === "verify" || mode === "verify-red" || mode === "verify-green") {
    const task = loadTask(); hardDeadline(task);
    extractStdinTar(); installDeps();
    let ok = false, detail = {};
    if (mode === "verify") {
      const r = await runAll([...task.test_commands, ...task.verify_commands], { cwd: WORK, timeoutMs: 20 * 60_000 });
      ok = r.ok; detail = { steps: r.results.map((x) => ({ command: x.command, code: x.code })) };
    } else {
      if (!task.regression_test) die("no regression_test in the task");
      const r = await runRegression({ file: task.regression_test, cwd: WORK });
      ok = mode === "verify-red" ? isRed(r.result) : isGreen(r.result);
      detail = { failed: r.result?.failed ?? null, passed: r.result?.passed ?? null };
    }
    console.log("VERIFYSTEP:" + JSON.stringify({ mode, ok, ...detail }));   // display only: the host trusts the exit code
    process.exit(ok ? 0 : 1);
  } else die(`unknown mode ${JSON.stringify(mode)}`);
} catch (e) { die(`fatal: ${e?.message ?? e}`); }
