#!/usr/bin/env node
// Usage: node scripts/agent/publish.mjs <run-dir> <task.json> [--publish]
// Default is a dry run: judge the patch, verify it in a no-network container, write pr-body.md. With --publish it also pushes
// agent/<task-id> and opens a DRAFT PR using YOUR git and gh credentials. Nothing is merged or deployed.
import { fileURLToPath } from "node:url";
import path from "node:path";
import { run } from "./lib/exec.mjs";
import { prepare, publish, assertToolingMatchesMain } from "./lib/publisher.mjs";

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  const doPublish = args.includes("--publish");
  const [runDir, taskFile] = args.filter((a) => !a.startsWith("--"));
  if (!runDir || !taskFile) { console.error("usage: publish.mjs <run-dir> <task.json> [--publish]"); process.exit(64); }
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  try {
    if (doPublish) assertToolingMatchesMain({ repoRoot, run });   // before any verification runs with this checkout
    const p = prepare({ repoRoot, runDir: path.resolve(runDir), hostTaskFile: path.resolve(taskFile), run });
    if (!p.ok) { console.error(`REFUSED at ${p.stage}: ${p.why}`); if (p.detail) console.error(JSON.stringify(p.detail, null, 2)); process.exit(1); }
    console.log(`Verified: ${p.totals.files} files, ${p.totals.added} added lines.\nPR body: ${path.join(path.resolve(runDir), "pr-body.md")}`);
    if (!doPublish) { console.log("Dry run only. Re-run with --publish to push the branch and open a DRAFT PR."); process.exit(0); }
    console.log(publish({ repoRoot, prepared: p, run }));
  } catch (e) { console.error(`REFUSED: ${e.message}`); process.exit(2); }
}
