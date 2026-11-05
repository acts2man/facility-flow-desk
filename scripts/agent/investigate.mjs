#!/usr/bin/env node
// Usage: node scripts/agent/investigate.mjs <task.json> [--ref origin/main]
// Stage 1: READ-ONLY investigation in the same sandbox (no write tools, no credentials, model access only through the gateway).
// Produces <run-dir>/investigation.md for you to read and <run-dir>/investigation.json for the implementation stage. If a protected
// file must change, the report says so and the implementation stage will refuse to run: that is a decision for a person.
import { fileURLToPath } from "node:url";
import path from "node:path";
import { run, runAsync } from "./lib/exec.mjs";
import { launch } from "./lib/launcher.mjs";

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  const i = args.indexOf("--ref"); const ref = i === -1 ? "origin/main" : args.splice(i, 2)[1];
  const taskFile = args[0];
  if (!taskFile) { console.error("usage: investigate.mjs <task.json> [--ref origin/main]"); process.exit(64); }
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  try {
    if (ref === "origin/main") run("git", ["fetch", "origin", "main"], { cwd: repoRoot });   // snapshot the current main, not a stale local copy
    const r = await launch({ mode: "investigate", repoRoot, taskFile: path.resolve(taskFile), ref, run: runAsync, runSync: run });
    console.log(JSON.stringify({ run_dir: r.runDir, source_sha: r.sha, status: r.report?.status ?? r.result?.status, elevated_reason: r.report?.elevated_reason || undefined, output_ok: r.outputOk, problems: r.problems }, null, 2));
    if (r.report) console.log(`\nRead: ${path.join(r.runDir, "investigation.md")}`);
    if (r.report?.status === "ready") console.log(`Then: node scripts/agent/run-agent.mjs ${taskFile} --investigation ${path.join(r.runDir, "investigation.json")}`);
    process.exit(r.outputOk && r.report?.status === "ready" ? 0 : r.report?.status === "needs_elevated_review" ? 3 : 1);
  } catch (e) { console.error(`REFUSED: ${e.message}`); process.exit(2); }
}
