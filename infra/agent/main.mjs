// Container entrypoint. Modes:
//   selftest  security-boundary checks, nothing else
//   agent     read a tar snapshot from stdin, run the task loop, write whitelisted files to /out
//   verify    read a tar of the patched tree from stdin, run the task's verify commands (network none), write /out/verify.json
// Fails closed: unknown mode, invalid task, or any thrown error exits non-zero.

import fs from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { validateTask } from "./lib/task.mjs";
import { runAll } from "./lib/cmd.mjs";
import { runSelftest } from "./selftest.mjs";
import { runAgent, claudeEnv } from "./agent-loop.mjs";
import { git } from "./lib/changeSet.mjs";

const WORK = "/work/repo";
const die = (m) => { console.error(`[agent] ${m}`); process.exit(2); };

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
  // Dependencies were installed from the lockfile at image build time; copy them in so tests can run offline.
  if (fs.existsSync("/opt/deps/node_modules")) execFileSync("cp", ["-a", "/opt/deps/node_modules", `${WORK}/node_modules`]);
}

function freshRepo() {
  // The snapshot has no history and no remote: one commit, local identity only.
  git(["init", "-q", "-b", "base"], { cwd: WORK });
  git(["-c", "user.name=agent", "-c", "user.email=agent@invalid", "add", "-A"], { cwd: WORK });
  git(["-c", "user.name=agent", "-c", "user.email=agent@invalid", "commit", "-q", "-m", "snapshot"], { cwd: WORK });
}

const mode = process.argv[2];
try {
  if (mode === "selftest") {
    const r = await runSelftest({ expectProxy: process.env.AGENT_EXPECT_PROXY !== "0" });
    console.log(JSON.stringify(r, null, 2));
    process.exit(r.ok ? 0 : 3);
  } else if (mode === "agent") {
    const task = loadTask();
    if (!process.env.ANTHROPIC_API_KEY) die("no model key provided");
    extractStdinTar(); installDeps(); freshRepo();
    const result = await runAgent({
      task, repoDir: WORK, outDir: "/out", claudeBin: process.env.AGENT_CLAUDE_BIN ?? "claude",
      env: claudeEnv({ apiKey: process.env.ANTHROPIC_API_KEY, proxy: process.env.HTTPS_PROXY }),
      systemPrompt: fs.readFileSync("/opt/agent/prompt.md", "utf8"),
    });
    console.log(JSON.stringify(result));
    process.exit(result.status === "passed" ? 0 : 1);
  } else if (mode === "verify") {
    const task = loadTask();
    extractStdinTar(); installDeps();
    const r = await runAll([...task.test_commands, ...task.verify_commands], { cwd: WORK });
    fs.mkdirSync("/out", { recursive: true });
    fs.writeFileSync("/out/verify.json", JSON.stringify({ ok: r.ok, results: r.results.map((x) => ({ command: x.command, code: x.code, ms: x.ms, tail: x.tail })) }, null, 2));
    process.exit(r.ok ? 0 : 1);
  } else die(`unknown mode ${JSON.stringify(mode)}`);
} catch (e) { die(`fatal: ${e?.message ?? e}`); }
