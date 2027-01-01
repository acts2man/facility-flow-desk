#!/usr/bin/env node
// Build docs/agent/context/db-baseline.json from read-only introspection output.
//
// WHY A COMMITTED BASELINE. The engineering agent runs in a Claude Code session with the REPOSITORY ONLY - by design it has no
// database access and must not ask for any. But the repository does not describe the whole database: 83 live tables have no
// CREATE TABLE in any committed migration, 40 more only appear through later ALTERs, and ~100 policies and ~75 triggers were
// created by direct applies before #806 (CLAUDE.md section 0A). Without this file an agent either invents columns or refuses to
// answer. With it, the agent reads live-verified schema facts offline, and `dbIndex.compareWithBaseline` can say exactly where
// the repository and production disagree.
//
// WHAT IS IN IT: schema only - table/column names, types, nullability, RLS flags, policy predicates reduced to a shape,
// trigger wiring, function names with their SECURITY DEFINER flag, cron schedules.
// WHAT IS DELIBERATELY NOT IN IT: any row of data, any function body, any cron command text, any grant to a specific person.
// Function bodies and cron commands are excluded because they have historically carried secrets (the retired timesheet cron
// token was hard-coded in three functions - CLAUDE.md section 11). The output is scanned for secrets before it is written.
//
// USAGE (the introspection queries are in docs/agent/KNOWLEDGE_SYSTEM.md; run them read-only, save each result verbatim):
//   node scripts/agent/db-baseline.mjs --in <dir> [--read-at YYYY-MM-DD] [--out docs/agent/context/db-baseline.json] [--check]
// Expected files in <dir>: tables.txt views.txt crons.txt fns.txt policies.txt triggers.txt cols*.txt
// --check rebuilds and compares with the committed file instead of writing (exit 1 on difference).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scanText } from "../../infra/agent/lib/secretScan.mjs";
import { migrationFiles } from "../../infra/agent/lib/dbIndex.mjs";

// Pacific calendar date. Node is UTC here, and a UTC slice is a different day
// for eight hours of every Pacific day.
const todayLA = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date());

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const opt = (n, d = undefined) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const inDir = opt("--in");
// --snapshot takes the single JSON document public.ai_dev_schema_snapshot()
// returns, in place of the seven hand-saved .txt files. Same output, no human
// in the loop: that function reads pg_catalog only, so it cannot return a row,
// a function body or a cron command (see its migration header and proof).
const snapshotPath = opt("--snapshot");
const outArg = opt("--out", "docs/agent/context/db-baseline.json");
const outPath = path.isAbsolute(outArg) ? outArg : path.join(ROOT, outArg);
const check = args.includes("--check");
if (!inDir && !snapshotPath) { console.error("--in <dir> or --snapshot <file.json> is required (see the file header)"); process.exit(64); }
if (inDir && snapshotPath) { console.error("pass --in or --snapshot, not both"); process.exit(64); }

const snapshot = snapshotPath
  ? JSON.parse(fs.readFileSync(path.isAbsolute(snapshotPath) ? snapshotPath : path.join(ROOT, snapshotPath), "utf8"))
  : null;
if (snapshot) {
  for (const key of ["tables", "views", "functions", "policies", "triggers", "crons"]) {
    if (!Array.isArray(snapshot[key])) { console.error(`the snapshot is missing the "${key}" list`); process.exit(65); }
  }
}

const read = (name, required = true) => {
  if (!inDir) { console.error(`internal: tried to read ${name} with no --in directory`); process.exit(65); }
  const p = path.join(inDir, name);
  if (!fs.existsSync(p)) { if (required) { console.error(`missing ${name} in ${inDir}`); process.exit(65); } return ""; }
  return fs.readFileSync(p, "utf8").trim();
};
const rows = (text) => text.split("~").map((r) => r.trim()).filter(Boolean).map((r) => r.split("|"));
const bool = (v) => v === "1";

// ---- tables + columns ------------------------------------------------------------------------------------------------
const tables = snapshot
  ? snapshot.tables.map((t) => ({ name: t.name, column_count: Number(t.column_count), rls: !!t.rls, columns: t.columns }))
  : rows(read("tables.txt")).map(([name, cols, rls]) => ({ name, column_count: Number(cols), rls: bool(rls) }));
const byName = new Map(tables.map((t) => [t.name, t]));

// In snapshot mode every table carries its columns, so the count is simply the
// number of tables; the .txt path captures columns only for some of them.
let captured = snapshot ? tables.length : 0;
if (!snapshot) {
const colFiles = fs.readdirSync(inDir).filter((f) => /^cols.*\.txt$/.test(f)).sort();
for (const f of colFiles) {
  for (const [name, list] of rows(read(f))) {
    const t = byName.get(name);
    if (!t) { console.error(`columns for an unknown table: ${name}`); process.exit(66); }
    // A type can contain a comma (numeric(12,2)), so a column boundary is a comma followed by "<name>:".
    t.columns = (list ?? "").split(/,(?=[A-Za-z_]\w*:)/).filter(Boolean).map((c) => {
      const m = /^([A-Za-z_]\w*):([\s\S]+):([01])$/.exec(c.trim());
      if (!m) { console.error(`${name}: cannot read the column definition ${JSON.stringify(c)}`); process.exit(67); }
      return { name: m[1], type: m[2], nullable: !bool(m[3]) };
    });
    if (t.columns.length !== t.column_count) { console.error(`${name}: ${t.columns.length} columns captured but the live count is ${t.column_count}`); process.exit(67); }
    captured++;
  }
}
}

// ---- the rest ---------------------------------------------------------------------------------------------------------
const views = snapshot
  ? snapshot.views.map((v) => ({ name: v.name, column_count: Number(v.column_count), security_invoker: !!v.security_invoker }))
  : rows(read("views.txt")).map(([name, cols]) => ({ name, column_count: Number(cols) }));
const functions = snapshot
  ? snapshot.functions.map((f) => ({ name: f.name, security_definer: !!f.security_definer }))
  : read("fns.txt").split(",").map((s) => s.trim()).filter(Boolean).map((s) => ({ name: s.replace(/\*$/, ""), security_definer: s.endsWith("*") }));
const policies = snapshot
  ? snapshot.policies.map((p) => ({ table: p.table, name: p.name, command: String(p.command).toLowerCase(),
      roles: p.roles ?? [], permissive: String(p.permissive ?? "").toLowerCase(), using: p.using ?? null, check: p.check ?? null }))
  : rows(read("policies.txt")).map(([table, name, command, roles, permissive, using, withCheck]) => ({
      table, name, command: command.toLowerCase(), roles: (roles ?? "").split("+").filter(Boolean),
      permissive: (permissive ?? "").toLowerCase(), using: using || null, check: withCheck || null,
    }));
const triggers = snapshot
  ? snapshot.triggers.map((t) => ({ table: t.table, name: t.name, timing: t.timing,
      events: t.events ?? [], for_each: t.for_each, function: t.function, enabled: !!t.enabled }))
  : rows(read("triggers.txt")).map(([table, name, timing, events, forEach, fn, enabled]) => ({
      table, name, timing, events: (events ?? "").split("+").filter(Boolean), for_each: forEach, function: fn, enabled: enabled === "enabled",
    }));
const crons = snapshot
  ? snapshot.crons.map((c) => ({ jobname: c.jobname, schedule: c.schedule, active: !!c.active,
      calls_edge_function: c.calls_edge_function ?? null, calls_sql_function: c.calls_sql_function ?? null }))
  : rows(read("crons.txt")).map(([jobname, schedule, active, edge, sql]) => ({
      jobname, schedule, active: bool(active), calls_edge_function: edge || null, calls_sql_function: sql || null,
    }));

// ---- provenance: which live objects the repository can explain ---------------------------------------------------------
const migrations = migrationFiles(ROOT);
const sqlAll = migrations.map((m) => fs.readFileSync(path.join(ROOT, m.path), "utf8")).join("\n");
const hasCreateTable = (name) => new RegExp(`create\\s+table\\s+(?:if\\s+not\\s+exists\\s+)?(?:public\\.)?"?${name}"?\\b`, "i").test(sqlAll);
const noColumns = tables.filter((t) => !t.columns).map((t) => t.name);
const describedByMigrations = noColumns.filter(hasCreateTable);
const notDescribedAnywhere = noColumns.filter((n) => !describedByMigrations.includes(n));

const baseline = {
  schema_version: 1,
  source: "read-only introspection of the live Supabase project; schema only (no rows, no function bodies, no cron command text)",
  // The snapshot carries the date the database was actually read, in Pacific
  // time, which is the honest value: a UTC slice here rolls to tomorrow after
  // ~4pm PT (architecture rule 10).
  read_at: opt("--read-at", snapshot?.read_at ?? todayLA()),
  last_migration_in_ledger: opt("--ledger-max", null),
  last_migration_in_repo: migrations.at(-1)?.version ?? null,
  counts: {
    tables: tables.length, tables_with_columns_captured: captured, views: views.length,
    functions: functions.length, functions_security_definer: functions.filter((f) => f.security_definer).length,
    policies: policies.length, policies_open_to_any_authenticated_user: policies.filter((p) => p.permissive === "permissive" && p.using === "OPEN" && p.command === "all").length,
    triggers: triggers.length, crons: crons.length, crons_active: crons.filter((c) => c.active).length,
  },
  limits: [
    "Schema facts only. Nothing here is data, and no function body or cron command text is included.",
    "Policy predicates are reduced to a shape: OPEN means the predicate is literally `true` (every authenticated caller passes), `name()` means the predicate is exactly that function call, `expr` means a longer expression that must be read in the migration or in live.",
    "Columns were captured only for tables the migrations cannot describe on their own; a table with no `columns` key here is described by its CREATE TABLE in supabase/migrations.",
    "Functions carry a name and the SECURITY DEFINER flag only. Argument lists, return types and bodies come from the migrations (infra/agent/lib/dbIndex.mjs).",
    "pg_trgm / fuzzystrmatch extension functions are excluded.",
  ],
  tables_described_by_their_create_table_in_migrations: describedByMigrations,
  tables_not_described_anywhere: notDescribedAnywhere,
  tables, views, functions, policies, triggers, crons,
};

// One record per line: compact enough to commit, and a column added to one table changes exactly one line in review.
const line = (v) => JSON.stringify(v);
const serialize = (o) => {
  const parts = [];
  for (const [k, v] of Object.entries(o)) {
    if (Array.isArray(v) && v.length && typeof v[0] === "object") parts.push(` ${line(k)}: [\n${v.map((x) => "  " + line(x)).join(",\n")}\n ]`);
    else parts.push(` ${line(k)}: ${line(v)}`);
  }
  return `{\n${parts.join(",\n")}\n}\n`;
};
const json = serialize(baseline);

const findings = scanText(json, { strict: true });
if (findings.length) { console.error(`refusing to write: the baseline would contain ${findings.length} secret-like value(s): ${findings.map((f) => f.kind ?? f.rule ?? "?").join(", ")}`); process.exit(68); }

if (check) {
  const have = fs.existsSync(outPath) ? fs.readFileSync(outPath, "utf8") : "";
  if (have === json) { console.log("db-baseline.json matches the introspection input"); process.exit(0); }
  console.error("db-baseline.json differs from the introspection input in " + inDir); process.exit(1);
}
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, json);
JSON.parse(json);                                              // the hand-rolled serializer must still produce valid JSON
console.log(JSON.stringify({ wrote: path.relative(ROOT, outPath), bytes: json.length, counts: baseline.counts, described_by_migrations: describedByMigrations.length, not_described_anywhere: notDescribedAnywhere }, null, 1));
