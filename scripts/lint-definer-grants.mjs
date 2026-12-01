#!/usr/bin/env node
/**
 * Guard: a new SECURITY DEFINER function must not be left executable by PUBLIC or `anon`.
 *
 * WHY THIS EXISTS. PostgreSQL grants EXECUTE to PUBLIC on every new function, and Supabase's `anon` role inherits
 * PUBLIC. A SECURITY DEFINER function runs as its owner and so bypasses RLS, which makes an anon-executable definer
 * function a hole straight through row-level security. That default has now been found TWICE in unrelated places:
 * eleven AI Developer functions (migration 20261122042112) and three resident/billing functions (20261123011500) -
 * one of which, `suggest_billing_rate`, had no authorization check at all and returned a resident's monthly rate and
 * an invoice number to an unauthenticated caller. Neither was a mistake anyone made; both were the default.
 *
 * WHAT IT CHECKS. For every `create [or replace] function` in a migration this change ADDS or MODIFIES, if the
 * definition says `security definer`, the same file must also revoke PUBLIC/anon for that function - or the function
 * must be listed in the reviewed exception file. Nothing else: it does not read the live database (no credentials, no
 * network), it adds no job and no service, and it runs in the existing `lint` job alongside the other guards.
 *
 * WHAT IT DOES NOT CHECK. Functions already on `main` before this guard: they are the measured backlog, not this
 * change's doing, and failing the build on them would block every unrelated pull request. `--all` audits them on
 * demand and prints what it finds without failing.
 *
 *   node scripts/lint-definer-grants.mjs                    # files changed vs origin/main (what CI runs)
 *   node scripts/lint-definer-grants.mjs --changed-since <ref>
 *   node scripts/lint-definer-grants.mjs --all              # report over every migration, never fails
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const MIGRATIONS = path.join(ROOT, "supabase/migrations");
const EXCEPTIONS_FILE = path.join(ROOT, ".github/public-definer-functions.txt");

const args = process.argv.slice(2);
const all = args.includes("--all");
const sinceIdx = args.indexOf("--changed-since");
const since = sinceIdx >= 0 ? args[sinceIdx + 1] : "origin/main";

/** The reviewed exception list: one function name per line, `#` comments, a reason required on the same line. */
function readExceptions() {
  if (!fs.existsSync(EXCEPTIONS_FILE)) return new Map();
  const out = new Map();
  for (const [i, raw] of fs.readFileSync(EXCEPTIONS_FILE, "utf8").split("\n").entries()) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^([a-z_][a-z0-9_]*)\s*:\s*(.+)$/i.exec(line);
    if (!m) {
      console.error(`definer-grant guard: ${path.basename(EXCEPTIONS_FILE)} line ${i + 1} is not "function_name: why it is public"`);
      process.exit(1);
    }
    if (m[2].trim().length < 15) {
      console.error(`definer-grant guard: the reason for ${m[1]} is too short to be a review decision`);
      process.exit(1);
    }
    out.set(m[1], m[2].trim());
  }
  return out;
}

/** `create [or replace] function public.name(` → the names defined in this SQL, with the body that follows each. */
function definedFunctions(sql) {
  const out = [];
  const re = /create\s+(?:or\s+replace\s+)?function\s+(?:public\.)?([a-z_][a-z0-9_]*)\s*\(/gi;
  let m;
  while ((m = re.exec(sql))) {
    // The definition ends at the next `create ... function` or at the end of the file; `security definer` and the
    // language clause always sit before the body, so this window is enough to classify it.
    const next = re.lastIndex + sql.slice(re.lastIndex).search(/create\s+(?:or\s+replace\s+)?function\s/i);
    const end = next > re.lastIndex ? next : sql.length;
    out.push({ name: m[1], definition: sql.slice(m.index, end), at: m.index });
  }
  return out;
}

const REVOKE_RE = (name) =>
  new RegExp(`revoke[\\s\\S]{0,400}?(?:on\\s+function\\s+)?(?:public\\.)?${name}\\s*\\(`, "i");
/** A loop like `execute format('revoke all on function %s from anon', sig)` covers whatever it iterates over. */
const DYNAMIC_REVOKE_RE = /revoke\s+all\s+on\s+function\s+%s\s+from\s+(public|anon)/i;

function offences(file, sql, exceptions) {
  const found = [];
  const dynamic = DYNAMIC_REVOKE_RE.test(sql);
  for (const fn of definedFunctions(sql)) {
    if (!/security\s+definer/i.test(fn.definition)) continue;
    // A trigger function cannot be called usefully: PostgreSQL refuses it outside a trigger ("can only be called as
    // a trigger"). Granting it to anon is untidy, not a hole, and flagging ~half the schema's definer functions would
    // make the guard noise instead of a signal.
    if (/returns\s+trigger/i.test(fn.definition)) continue;
    if (exceptions.has(fn.name)) continue;
    if (dynamic) continue;
    const revokes = sql.match(REVOKE_RE(fn.name));
    const revokesFromPublicOrAnon =
      revokes && new RegExp(`revoke[\\s\\S]{0,400}?${fn.name}\\s*\\([^;]*?from[^;]*?\\b(public|anon)\\b`, "i").test(sql);
    if (!revokesFromPublicOrAnon) found.push({ file, name: fn.name });
  }
  return found;
}

/**
 * Migration files this change adds or modifies. The union of three views, so the guard gives the same answer in CI
 * (which sees commits) and on a developer's machine (where the file may not be committed yet):
 *   - committed vs the base ref, the working tree vs the base ref, and files git does not track yet.
 */
function changedMigrations() {
  const git = (args) => {
    try { return execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }); }
    catch { return null; }
  };
  const committed = git(["diff", "--name-only", "--diff-filter=AM", `${since}...HEAD`]);
  if (committed === null) {
    console.error(`definer-grant guard: could not diff against ${since}; run with --all or pass --changed-since`);
    process.exit(1);
  }
  const working = git(["diff", "--name-only", "--diff-filter=AM", since]) ?? "";
  const untracked = git(["ls-files", "--others", "--exclude-standard"]) ?? "";
  const isMigration = (f) => /^supabase\/migrations\/.+\.sql$/.test(f);
  return [...new Set([...committed.split("\n"), ...working.split("\n"), ...untracked.split("\n")])].filter(isMigration);
}

const exceptions = readExceptions();
const files = all
  ? fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).map((f) => `supabase/migrations/${f}`)
  : changedMigrations();

const bad = [];
for (const f of files) {
  const abs = path.join(ROOT, f);
  if (!fs.existsSync(abs)) continue;
  bad.push(...offences(f, fs.readFileSync(abs, "utf8"), exceptions));
}

if (all) {
  console.log(`definer-grant guard (--all, report only): ${bad.length} SECURITY DEFINER function definition(s) across ` +
              `${files.length} migrations do not revoke PUBLIC/anon in their own file.`);
  for (const b of bad.slice(0, 40)) console.log(`  ${b.file}  ${b.name}`);
  if (bad.length > 40) console.log(`  … and ${bad.length - 40} more`);
  process.exit(0);
}

if (bad.length) {
  console.error("definer-grant guard FAILED: a SECURITY DEFINER function runs as its owner and bypasses RLS, and");
  console.error("PostgreSQL grants EXECUTE to PUBLIC by default, which `anon` inherits. Each of these must either");
  console.error("revoke PUBLIC/anon in the same migration, or be listed in .github/public-definer-functions.txt");
  console.error("with the reason it is deliberately public:\n");
  for (const b of bad) console.error(`  ${b.file}  ->  ${b.name}`);
  console.error("\n  revoke all on function public.<name>(<args>) from public, anon;");
  console.error("  grant execute on function public.<name>(<args>) to authenticated, service_role;");
  process.exit(1);
}
console.log(`definer-grant guard: OK — ${files.length} changed migration file(s), every new SECURITY DEFINER function ` +
            `revokes PUBLIC/anon (or is a reviewed exception: ${exceptions.size}).`);
