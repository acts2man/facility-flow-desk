#!/usr/bin/env node
// Usage: node scripts/agent/run-agent.mjs <task.json> [--ref origin/main]
// Needs: a running Docker daemon, the image (build-image.mjs), ANTHROPIC_API_KEY in the environment (spend-capped key).
import { fileURLToPath } from "node:url";
import path from "node:path";
import { run } from "./lib/exec.mjs";
import { launch } from "./lib/launcher.mjs";

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  const refAt = args.indexOf("--ref");
  const ref = refAt !== -1 ? args.splice(refAt, 2)[1] : "origin/main";
  const taskFile = args[0];
  if (!taskFile) { console.error("usage: run-agent.mjs <task.json> [--ref origin/main]"); process.exit(64); }
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  try {
    const r = await launch({ repoRoot, taskFile: path.resolve(taskFile), ref, run });
    console.log(JSON.stringify({ run_dir: r.runDir, source_sha: r.sha, agent_exit: r.agentExit, output_ok: r.outputOk, problems: r.problems }, null, 2));
    console.log(`\nNext: node scripts/agent/publish.mjs ${r.runDir} ${taskFile}`);
    process.exit(r.agentExit === 0 && r.outputOk ? 0 : 1);
  } catch (e) { console.error(`REFUSED: ${e.message}`); process.exit(2); }
}
