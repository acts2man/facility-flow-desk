#!/usr/bin/env node
// Usage: node scripts/agent/publish.mjs <run-dir> <task.json> [--publish]
// Default is a dry run: judge the patch, verify it in a no-network container, write pr-body.md. With --publish it also pushes
// agent/<task-id> and opens a DRAFT PR using YOUR git and gh credentials. Nothing is merged or deployed.
// --json-summary (dry run only): also print one line "VERIFIED_SUMMARY {json}" with the verified tree, branch, files and checks, for the
// CRM worker (scripts/agent/crm-worker.mjs) to show the owner. Host-computed facts only.
import { fileURLToPath } from "node:url";
import path from "node:path";
import { run, runAsync } from "./lib/exec.mjs";
import { makeResources, installGuards } from "./lib/resources.mjs";
import { prepare, publish, assertToolingMatchesMain } from "./lib/publisher.mjs";

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  const doPublish = args.includes("--publish"), jsonSummary = args.includes("--json-summary");
  const [runDir, taskFile] = args.filter((a) => !a.startsWith("--"));
  if (!runDir || !taskFile) { console.error("usage: publish.mjs <run-dir> <task.json> [--publish]"); process.exit(64); }
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const resources = makeResources(run);
  const uninstall = installGuards(resources, { deadlineMs: 3 * 60 * 60_000, log: (m) => console.error(`publisher: ${m}; cleaning up`) });
  const mixed = (cmd, args, o) => (cmd === "docker" ? runAsync(cmd, args, o) : run(cmd, args, o));   // long container runs stay interruptible
  try {
    if (doPublish) assertToolingMatchesMain({ repoRoot, run });   // before any verification runs with this checkout
    const p = await prepare({ repoRoot, runDir: path.resolve(runDir), hostTaskFile: path.resolve(taskFile), run: mixed, resources });
    if (!p.ok) { console.error(`REFUSED at ${p.stage}: ${p.why}`); if (p.detail) console.error(JSON.stringify(p.detail, null, 2)); process.exitCode = 1; }
    else {
      console.log(`Verified: ${p.totals.files} files, ${p.totals.added} added lines.\nPR body: ${path.join(path.resolve(runDir), "pr-body.md")}`);
      if (!doPublish) console.log("Dry run only. Re-run with --publish to push the branch and open a DRAFT PR.");
      if (!doPublish && jsonSummary) console.log(`VERIFIED_SUMMARY ${JSON.stringify({ tree: p.tree, branch: p.branch, source_sha: p.meta.source_sha, totals: p.totals, files: p.files.map((f) => ({ filename: f.filename, status: f.status, added: f.added, deleted: f.deleted })), steps: p.steps.map((s) => ({ step: s.step, ok: s.ok })) })}`);
      else console.log(publish({ repoRoot, prepared: p, run }));
    }
  } catch (e) { console.error(`REFUSED: ${e.message}`); process.exitCode = 2; }
  finally { uninstall(); resources.cleanup(); }
}
