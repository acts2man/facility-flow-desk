#!/usr/bin/env node
// Read-only architecture queries for the investigating agent.
//   node /opt/agent/tools/arch.mjs search "<words>"      files, docs and routes related to the words
//   node /opt/agent/tools/arch.mjs file <path>           one module: kind, domain, exports, imports, db objects, permission gates, protection
//   node /opt/agent/tools/arch.mjs deps <path> [depth]   what it imports and what imports it (transitive)
//   node /opt/agent/tools/arch.mjs tests <path>          tests that cover it directly or through importers
//   node /opt/agent/tools/arch.mjs protected <path>...   whether the policy would refuse a change to each path
//   node /opt/agent/tools/arch.mjs stale                 has the repository drifted from the index? (exit 3 = stale)
//   node /opt/agent/tools/arch.mjs reindex               rebuild the index from the working tree
//   node /opt/agent/tools/arch.mjs check-report < f.json  validate an investigation report (same validator the host uses); prints OK or the errors
// Output is JSON. The index is rebuilt from the snapshot at the start of every run; this tool only reads it.

import fs from "node:fs";
import path from "node:path";
import { buildIndex, checkIndex, search, deps, testsFor, describeFile } from "../lib/archIndex.mjs";
import { protectedReason } from "../lib/policy.mjs";
import { validateTask } from "../lib/task.mjs";
import { extractJson, validateInvestigation } from "../lib/investigation.mjs";
import { explainErrors } from "../lib/reportSchema.mjs";

const ROOT = process.env.ARCH_ROOT ?? process.cwd();
const INDEX = process.env.ARCH_INDEX ?? "/work/arch/index.json";
const out = (v) => console.log(JSON.stringify(v, null, 1).slice(0, 30000));
const load = () => JSON.parse(fs.readFileSync(INDEX, "utf8"));
const [cmd, ...args] = process.argv.slice(2);

try {
  if (cmd === "reindex") {
    const idx = buildIndex({ root: ROOT });
    fs.mkdirSync(path.dirname(INDEX), { recursive: true }); fs.writeFileSync(INDEX, JSON.stringify(idx));
    out({ rebuilt: true, counts: idx.counts });
  } else if (cmd === "stale") {
    const c = checkIndex({ index: load(), root: ROOT });
    out(c); process.exit(c.fresh ? 0 : 3);
  } else if (cmd === "check-report") {
    // read-only: validates JSON from stdin against the task mounted at /task/task.json with the SAME validator the host re-runs
    const taskFile = process.env.ARCH_TASK ?? "/task/task.json";
    const t = validateTask(JSON.parse(fs.readFileSync(taskFile, "utf8"))); if (!t.ok) { console.log("task file invalid: " + t.errors.join("; ")); process.exit(2); }
    const raw = extractJson(fs.readFileSync(0, "utf8")); if (!raw) { console.log("ERRORS:\n- stdin does not contain a JSON object"); process.exit(1); }
    const v = validateInvestigation({ raw, task: t.task, index: load(), root: ROOT, sourceSha: "0".repeat(40) });
    if (!v.ok) { console.log("ERRORS (fix all, then run again):\n" + explainErrors(v.errors)); process.exit(1); }
    if (v.report.status !== "ready") { console.log(`VALID but status is ${v.report.status}: ${v.report.elevated_reason}. A person must review this before any implementation.`); process.exit(3); }
    console.log(v.report.computed.scope_gaps.length ? `OK (note: the owner's task also lists ${v.report.computed.scope_gaps.join(", ")}, which this report does not support)` : "OK"); process.exit(0);
  } else if (cmd === "search") out(search(load(), args.join(" ")));
  else if (cmd === "file") out(describeFile(load(), args[0]) ?? { error: "not in the index (new file, or not source)" });
  else if (cmd === "deps") out(deps(load(), args[0], Math.min(3, Number(args[1]) || 2)));
  else if (cmd === "tests") out(testsFor(load(), args[0]));
  else if (cmd === "protected") out(args.map((p) => ({ path: p, protected: protectedReason(p) })));
  else { console.error("usage: arch.mjs search|file|deps|tests|protected|stale|reindex|check-report"); process.exit(64); }
} catch (e) { console.error(`arch: ${e.message}`); process.exit(2); }
