#!/usr/bin/env node
// Read-only architecture queries for the investigating agent.
//   node /opt/agent/tools/arch.mjs search "<words>"      files, docs and routes related to the words
//   node /opt/agent/tools/arch.mjs file <path>           one module: kind, domain, exports, imports, db objects, permission gates, protection
//   node /opt/agent/tools/arch.mjs deps <path> [depth]   what it imports and what imports it (transitive)
//   node /opt/agent/tools/arch.mjs tests <path>          tests that cover it directly or through importers
//   node /opt/agent/tools/arch.mjs protected <path>...   whether the policy would refuse a change to each path
//   node /opt/agent/tools/arch.mjs db <table>            one table: columns, constraints, indexes, RLS, policies, triggers, and which migration each fact came from
//   node /opt/agent/tools/arch.mjs fn <name>             one database function: every committed definition, newest last, with security and the tables it reads
//   node /opt/agent/tools/arch.mjs users <table>         what inside the database reads or writes that table (functions, triggers, views, cron jobs)
//   node /opt/agent/tools/arch.mjs dbsearch "<words>"    database objects whose names match: tables, functions, triggers, cron jobs
//   node /opt/agent/tools/arch.mjs know "<words>"        what this repository KNOWS, split into facts / unverified / open questions (never mix them)
//   node /opt/agent/tools/arch.mjs drift                 where the committed migrations and the live baseline disagree
//   node /opt/agent/tools/arch.mjs stale                 has the repository drifted from the index? (exit 3 = stale)
//   node /opt/agent/tools/arch.mjs reindex               rebuild the index from the working tree
//   node /opt/agent/tools/arch.mjs check-report < f.json  validate an investigation report (same validator the host uses); prints OK or the errors
// Output is JSON. The index is rebuilt from the snapshot at the start of every run; this tool only reads it.

import fs from "node:fs";
import path from "node:path";
import { buildIndex, checkIndex, search, deps, testsFor, describeFile } from "../lib/archIndex.mjs";
import { buildDbIndex, describeTable, describeFunction, tableUsers, searchDb, compareWithBaseline } from "../lib/dbIndex.mjs";
import { loadKnowledge, loadBaseline, queryKnowledge } from "../lib/knowledge.mjs";
import { protectedReason, reviewReason, changeTier } from "../lib/policy.mjs";
import { validateTask } from "../lib/task.mjs";
import { extractJson, validateInvestigation } from "../lib/investigation.mjs";
import { explainErrors } from "../lib/reportSchema.mjs";

const ROOT = process.env.ARCH_ROOT ?? process.cwd();
const INDEX = process.env.ARCH_INDEX ?? "/work/arch/index.json";
const out = (v) => console.log(JSON.stringify(v, null, 1).slice(0, 30000));
const load = () => JSON.parse(fs.readFileSync(INDEX, "utf8"));
const DB_INDEX = process.env.ARCH_DB_INDEX ?? "/work/arch/db.json";
// The schema model is folded from the committed migrations (about 0.3s). It is cached beside the architecture index when that
// directory exists, so repeated calls in one run are free.
const loadDb = () => {
  try { const c = JSON.parse(fs.readFileSync(DB_INDEX, "utf8")); if (c.schema_version) return c; } catch { /* rebuild */ }
  const m = buildDbIndex({ root: ROOT });
  try { fs.mkdirSync(path.dirname(DB_INDEX), { recursive: true }); fs.writeFileSync(DB_INDEX, JSON.stringify(m)); } catch { /* read-only is fine */ }
  return m;
};
/** One table, joined: what the migrations say, what the live baseline says, and which columns only live knows about. */
const tableView = (name) => {
  const model = loadDb(), baseline = loadBaseline(ROOT);
  const fromRepo = describeTable(model, name);
  const live = (baseline?.tables ?? []).find((t) => t.name === name) ?? null;
  const livePolicies = (baseline?.policies ?? []).filter((p) => p.table === name);
  const liveTriggers = (baseline?.triggers ?? []).filter((t) => t.table === name);
  if (!fromRepo && !live) return { error: `no table named ${name} in the migrations or the live baseline` };
  const repoCols = new Set((fromRepo?.columns ?? []).map((c) => c.name));
  return {
    table: name,
    exists_in_live: !!live,
    live: live && { column_count: live.column_count, rls_enabled: live.rls, columns: live.columns ?? "described by its CREATE TABLE in supabase/migrations" },
    from_migrations: fromRepo,
    columns_only_live_knows: (live?.columns ?? []).filter((c) => !repoCols.has(c.name)).map((c) => c.name),
    live_policies: livePolicies,
    live_triggers: liveTriggers,
    reminder: "OPEN in a live policy means its predicate is literally true: every authenticated caller passes, so that table's real gate is application code or a SECURITY DEFINER function.",
  };
};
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
  else if (cmd === "protected") out(args.map((p) => ({ path: p, tier: changeTier(p), protected: protectedReason(p) ?? reviewReason(p) })));
  else if (cmd === "db") out(tableView(String(args[0] ?? "").toLowerCase()));
  else if (cmd === "fn") {
    const model = loadDb();
    const defs = describeFunction(model, args[0] ?? "");
    const live = (loadBaseline(ROOT)?.functions ?? []).find((f) => f.name === String(args[0] ?? "").toLowerCase()) ?? null;
    out({ name: args[0], exists_in_live: !!live, live, definitions_in_migrations: defs, note: defs.length ? "The last definition wins; earlier ones are history." : "No committed definition: it predates the ledger or was applied directly. Read it in live before changing anything that calls it." });
  }
  else if (cmd === "users") out(tableUsers(loadDb(), args[0] ?? ""));
  else if (cmd === "dbsearch") out(searchDb(loadDb(), args.join(" ")));
  else if (cmd === "know") {
    const k = loadKnowledge(ROOT);
    const q = queryKnowledge(k, { text: args.join(" ") || null, table: process.env.ARCH_KNOW_TABLE ?? null, topic: process.env.ARCH_KNOW_TOPIC ?? null }, { root: ROOT });
    out({ ...q, how_to_read_this: "facts may be stated as true; unverified must be checked before you rely on it (say so in the report); questions are known holes - do not guess an answer." });
  }
  else if (cmd === "drift") out(compareWithBaseline(loadDb(), loadBaseline(ROOT)));
  else { console.error("usage: arch.mjs search|file|deps|tests|protected|db|fn|users|dbsearch|know|drift|stale|reindex|check-report"); process.exit(64); }
} catch (e) { console.error(`arch: ${e.message}`); process.exit(2); }
