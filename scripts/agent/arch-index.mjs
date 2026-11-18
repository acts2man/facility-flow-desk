#!/usr/bin/env node
// Usage: node scripts/agent/arch-index.mjs [--check] [--search "<words>"] [--db-drift]
//
// Builds the whole knowledge system for the current checkout and reports whether it still matches the code:
//   * the architecture index (source modules, imports, routes, gates) against the curated domain map (docs/agent/context/domains.json):
//     dead globs, missing docs, files that belong to no domain;
//   * the database model folded from the committed migrations against the live baseline (docs/agent/context/db-baseline.json):
//     tables live has and the repository cannot describe, tables the repository has and live does not, column-count gaps;
//   * the knowledge store (docs/agent/context/knowledge.json): shape, unknown domains or tables, evidence that has vanished, and
//     records whose evidence changed (reported, not fatal - a changed record stops being served as fact until someone re-pins it).
//
// --check exits 1 when the domain map has drifted, the baseline is missing or inconsistent, or the knowledge store is invalid.
// --db-drift prints only the database comparison.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildIndex, validateDomains, loadDomains, search } from "../../infra/agent/lib/archIndex.mjs";
import { buildDbIndex, compareWithBaseline } from "../../infra/agent/lib/dbIndex.mjs";
import { loadKnowledge, loadBaseline, validateKnowledge, checkFreshness } from "../../infra/agent/lib/knowledge.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const index = buildIndex({ root });
if (args.includes("--search")) { console.log(JSON.stringify(search(index, args[args.indexOf("--search") + 1] ?? ""), null, 1)); process.exit(0); }
const db = buildDbIndex({ root });
const baseline = loadBaseline(root);
const drift = compareWithBaseline(db, baseline);
if (args.includes("--db-drift")) { console.log(JSON.stringify(drift, null, 1)); process.exit(0); }

const v = validateDomains({ index, domains: loadDomains(root), root });
const knowledge = loadKnowledge(root);
const kv = validateKnowledge({ knowledge, root, index, baseline });
const kf = checkFreshness({ knowledge, root });

// The baseline must describe every live table either by its own captured columns or by a CREATE TABLE in the migrations;
// anything else means an agent would have to invent columns.
const baselineProblems = [];
if (!baseline) baselineProblems.push("docs/agent/context/db-baseline.json is missing: run scripts/agent/db-baseline.mjs (see docs/agent/KNOWLEDGE_SYSTEM.md)");
else {
  if (baseline.schema_version !== 1) baselineProblems.push("db-baseline.json has an unexpected schema_version");
  if ((baseline.tables ?? []).length !== baseline.counts?.tables) baselineProblems.push("db-baseline.json table count does not match its own counts block");
  for (const t of baseline.tables ?? []) if (t.columns && t.columns.length !== t.column_count) baselineProblems.push(`db-baseline.json: ${t.name} column list does not match its column_count`);
  for (const n of baseline.tables_not_described_anywhere ?? []) baselineProblems.push(`live table ${n} is described neither by a migration nor by captured columns`);
  for (const n of drift.live_only_tables ?? []) if (!(baseline.tables ?? []).find((t) => t.name === n)?.columns) baselineProblems.push(`live-only table ${n} has no captured columns in the baseline`);
}

console.log(JSON.stringify({
  counts: index.counts,
  domain_map_ok: v.ok, problems: v.problems, files_in_no_domain: v.uncoveredCount, examples: v.uncovered.slice(0, 20),
  db: { ...db.counts, last_migration: db.last_migration, baseline_read_at: baseline?.read_at ?? null, baseline_ok: baselineProblems.length === 0, baseline_problems: baselineProblems.slice(0, 20) },
  db_drift: { live_only_tables: (drift.live_only_tables ?? []).length, repo_only_tables: drift.repo_only_tables ?? [], tables_without_a_create_file: (drift.tables_without_a_create_file ?? []).length, worst_column_gaps: (drift.column_count_gaps ?? []).slice(0, 5) },
  knowledge: { entries: (knowledge.entries ?? []).length, valid: kv.ok, problems: kv.problems, fresh: kf.fresh_count, stale: kf.stale.map((s) => ({ id: s.id, reasons: s.reasons })) },
}, null, 1));

const evidenceGone = kf.stale.some((s) => s.reasons.some((r) => r.startsWith("evidence file is gone")));
process.exit(args.includes("--check") && (!v.ok || !kv.ok || baselineProblems.length || evidenceGone) ? 1 : 0);
