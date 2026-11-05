#!/usr/bin/env node
// Usage: node scripts/agent/run-agent.mjs <task.json> --investigation <run-dir>/investigation.json [--ref origin/main]
// Implementation stage. Needs a running Docker daemon, the image (build-image.mjs) and ANTHROPIC_API_KEY (spend-capped, held only by the
// gateway container). Refuses to start without a fresh, ready investigation of the same commit when the task requires one.
import { fileURLToPath } from "node:url";
import path from "node:path";
import { run, runAsync } from "./lib/exec.mjs";
import { launch } from "./lib/launcher.mjs";

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  const take = (flag) => { const i = args.indexOf(flag); return i === -1 ? undefined : args.splice(i, 2)[1]; };
  const ref = take("--ref") ?? "origin/main", investigationFile = take("--investigation");
  const taskFile = args[0];
  if (!taskFile) { console.error("usage: run-agent.mjs <task.json> [--investigation <investigation.json>] [--ref origin/main]"); process.exit(64); }
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  try {
    if (ref === "origin/main") run("git", ["fetch", "origin", "main"], { cwd: repoRoot });   // snapshot the current main, not a stale local copy
    const r = await launch({ mode: "implement", repoRoot, taskFile: path.resolve(taskFile), investigationFile: investigationFile && path.resolve(investigationFile), ref, run: runAsync, runSync: run });
    console.log(JSON.stringify({ run_dir: r.runDir, source_sha: r.sha, status: r.result?.status, reason: r.result?.reason, agent_exit: r.agentExit, timed_out: r.timedOut, output_ok: r.outputOk, problems: r.problems }, null, 2));
    console.log(`\nNext: node scripts/agent/publish.mjs ${r.runDir} ${taskFile}`);
    process.exit(r.result?.status === "passed" && r.outputOk ? 0 : 1);
  } catch (e) { console.error(`REFUSED: ${e.message}`); process.exit(2); }
}
