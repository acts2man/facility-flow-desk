#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// Migration guard — static lint for supabase/migrations/*.sql
//
// This runs BEFORE any database is touched. It catches two classes of mistake
// that the SQL-only verify job (a local superuser reset) structurally cannot:
//
//   1. Direct writes to a PRIVILEGED CATALOG TABLE.
//      On Supabase the pg_cron catalog (cron.job / cron.job_run_details) is
//      owned by a privileged role. A migration that does
//          update cron.job set active = false where jobname = '…';
//      succeeds for a superuser (so a local reset never sees a problem) but
//      FAILS with "permission denied for table job" under the real,
//      non-superuser migration applier — which is exactly how a migration can
//      silently drop instead of turning main red. Use the supported API
//      instead: cron.schedule() / cron.unschedule() / cron.alter_job().
//      Reads (select … from cron.job) are fine and are NOT flagged.
//
//   2. Duplicate migration VERSION prefixes.
//      supabase db push keys history on the 14-digit version. Two files that
//      share a version collide on the schema_migrations primary key, so only
//      one is ever applied — a silent, order-dependent drop. Ten pre-existing
//      collisions (all already applied to prod) are grandfathered below; any
//      NEW collision fails the lint so the deterministic applier stays honest.
//
// Extend PRIVILEGED_PATTERNS as more no-touch catalogs surface.
//
//   node scripts/lint-migrations.mjs
//
// Exit 0 = clean, exit 1 = at least one violation.
// ─────────────────────────────────────────────────────────────────────────────
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, basename } from "node:path";

const MIGRATIONS_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "supabase",
  "migrations",
);

// Write patterns (INSERT/UPDATE/DELETE) against catalogs a migration must reach
// only through a supported function, never by a direct DML statement.
const PRIVILEGED_PATTERNS = [
  {
    // pg_cron internal catalog — use cron.schedule / cron.unschedule / cron.alter_job
    re: /\b(?:insert\s+into|update|delete\s+from)\s+(?:only\s+)?(?:"?cron"?\.)?"?job(?:_run_details)?"?\b/gi,
    catalog: "cron.job / cron.job_run_details",
    fix: "use cron.schedule() / cron.unschedule() / cron.alter_job() instead of writing the catalog directly",
    // Only treat as pg_cron when the schema is explicit; a bare `job` table in
    // public is a different thing. Require the cron. qualifier.
    requireQualified: /\bcron\.\s*"?job/i,
  },
];

// Version prefixes that already collide on prod and are grandfathered. These
// are all applied; the reconcile marks each unique version once. Do NOT add to
// this list — a new collision is a real bug the applier cannot survive.
const GRANDFATHERED_DUPLICATE_VERSIONS = new Set([
  "20260705000000",
  "20260727000000",
  "20260728000000",
  "20260803000000",
  "20260808120000",
  "20260824140000",
  "20260826120000",
  "20260905120000",
  "20260905140000",
  "20260909120000",
]);

// Strip SQL comments so patterns in `-- …` and `/* … */` never trip the lint.
//
// Comments are stripped everywhere they can legally appear, INCLUDING inside a
// dollar-quoted PL/pgSQL body (`do $$ … $$`, `create function … $$ … $$`),
// where `--` and `/* … */` are still comments. `resumeDollar` remembers that a
// comment interrupted a dollar body so we return to it when the comment ends.
// Stripping only ever REMOVES text from what the write-statement scan sees, so
// it can never invent a match — a real `update cron.job` statement (not itself
// commented out) is never inside a comment and is always still caught.
function stripComments(sql) {
  let out = "";
  let i = 0;
  const n = sql.length;
  let inLine = false;
  let inBlock = false;
  let inSingle = false; // '…'
  let inDollar = false;
  let dollarTag = "";
  let resumeDollar = false; // a comment interrupted a dollar body; return to it after
  while (i < n) {
    const two = sql.slice(i, i + 2);
    if (inLine) {
      if (sql[i] === "\n") {
        inLine = false;
        inDollar = resumeDollar;
        resumeDollar = false;
        out += "\n";
      }
      i += 1;
      continue;
    }
    if (inBlock) {
      if (two === "*/") {
        inBlock = false;
        inDollar = resumeDollar;
        resumeDollar = false;
        i += 2;
      } else {
        if (sql[i] === "\n") out += "\n";
        i += 1;
      }
      continue;
    }
    if (inSingle) {
      out += sql[i];
      if (sql[i] === "'") inSingle = false;
      i += 1;
      continue;
    }
    if (inDollar) {
      // A `--` or `/* … */` inside a PL/pgSQL body is a comment — strip it, then
      // resume the dollar body (checked before the closing-tag test so a comment
      // that contains the tag text can't be mistaken for the end of the body).
      if (two === "--") {
        inLine = true;
        resumeDollar = true;
        inDollar = false;
        i += 2;
        continue;
      }
      if (two === "/*") {
        inBlock = true;
        resumeDollar = true;
        inDollar = false;
        i += 2;
        continue;
      }
      if (sql.startsWith(dollarTag, i)) {
        out += dollarTag;
        i += dollarTag.length;
        inDollar = false;
        dollarTag = "";
      } else {
        out += sql[i];
        i += 1;
      }
      continue;
    }
    // not inside anything special
    if (two === "--") {
      inLine = true;
      i += 2;
      continue;
    }
    if (two === "/*") {
      inBlock = true;
      i += 2;
      continue;
    }
    if (sql[i] === "'") {
      inSingle = true;
      out += sql[i];
      i += 1;
      continue;
    }
    const dollar = /^\$[a-zA-Z0-9_]*\$/.exec(sql.slice(i));
    if (dollar) {
      dollarTag = dollar[0];
      inDollar = true;
      out += dollarTag;
      i += dollarTag.length;
      continue;
    }
    out += sql[i];
    i += 1;
  }
  return out;
}

function lineOf(text, index) {
  return text.slice(0, index).split("\n").length;
}

const files = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith(".sql"))
  .sort();

const violations = [];

// ── 1. privileged-catalog writes ────────────────────────────────────────────
for (const file of files) {
  const raw = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
  const code = stripComments(raw);
  for (const pat of PRIVILEGED_PATTERNS) {
    pat.re.lastIndex = 0;
    let m;
    while ((m = pat.re.exec(code)) !== null) {
      const snippet = m[0].replace(/\s+/g, " ").trim();
      if (pat.requireQualified && !pat.requireQualified.test(snippet)) continue;
      violations.push(
        `PRIVILEGED CATALOG WRITE  ${file}:${lineOf(code, m.index)}\n` +
          `    → ${snippet}\n` +
          `    catalog: ${pat.catalog}\n` +
          `    fix: ${pat.fix}`,
      );
    }
  }
}

// ── 2. duplicate version prefixes ───────────────────────────────────────────
const byVersion = new Map();
for (const file of files) {
  const v = basename(file).match(/^(\d{14})/);
  if (!v) {
    violations.push(
      `BAD MIGRATION NAME  ${file}\n` +
        `    fix: every migration must start with a 14-digit version, e.g. 20260910140000_name.sql`,
    );
    continue;
  }
  const arr = byVersion.get(v[1]) || [];
  arr.push(file);
  byVersion.set(v[1], arr);
}
for (const [version, group] of byVersion) {
  if (group.length > 1 && !GRANDFATHERED_DUPLICATE_VERSIONS.has(version)) {
    violations.push(
      `DUPLICATE VERSION  ${version}\n` +
        group.map((g) => `    → ${g}`).join("\n") +
        `\n    fix: give each migration a unique 14-digit version; supabase db push applies only one file per version`,
    );
  }
}

// ── report ──────────────────────────────────────────────────────────────────
if (violations.length === 0) {
  console.log(
    `migration guard: OK — ${files.length} migration files, no privileged-catalog writes, no new version collisions`,
  );
  process.exit(0);
}
console.error("migration guard: FAILED\n");
for (const v of violations) console.error(v + "\n");
console.error(
  `${violations.length} violation(s). These are the failure classes a local` +
    ` superuser reset cannot catch — fix them before merge.`,
);
process.exit(1);
