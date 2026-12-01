#!/usr/bin/env node
/**
 * Guard: anything NEW is locked when it is built. No later security cleanup.
 *
 * WHY THIS EXISTS. Roughly half this schema is open to any signed-in login - 112 of 245 live tables carry a
 * permissive `FOR ALL` policy whose predicate is literally `true` (docs/agent/SECURITY_REVIEW_BACKLOG.md item 1).
 * None of that was a mistake anyone made on purpose: a table starts out reachable, Supabase's default privileges hand
 * `anon` and `authenticated` every table privilege, a bucket starts public, and an edge function deployed without a
 * flag answers anybody. Closing those afterwards is slow, risky work that needs an owner decision per table. The only
 * cheap moment to lock something is the moment it is created. This guard makes that moment compulsory.
 *
 * WHAT IT CHECKS. Only migration files whose 14-digit version is LATER than the cutoff below, and only the ones this
 * change adds or modifies. For the new tables those files create:
 *   1. row level security is enabled (same pull request)
 *   2. nothing is granted to `anon` or PUBLIC
 *   3. TRUNCATE / REFERENCES / TRIGGER are revoked from `authenticated` (row security does NOT apply to TRUNCATE, so a
 *      policy alone would not stop a signed-in login from emptying the table)
 *   4. no policy says "any signed-in login can do anything" - named `authenticated_all`, or a predicate that is
 *      literally `true` for `authenticated` / `anon` / PUBLIC
 * and, in the same files:
 *   5. no public storage bucket
 * and, whenever supabase/config.toml changes:
 *   6. no edge function declared with `verify_jwt = false` unless it is on the reviewed allow-list
 *
 * Rules 4 and 6 have reviewed exception files (.github/open-table-exceptions.txt, .github/public-edge-functions.txt).
 * Each entry needs a written reason; the owner approves one by merging the pull request that adds it. Rules 1, 2, 3
 * and 5 have no exception: a table always gets row security, never answers to `anon`, and a bucket is never public.
 *
 * WHAT IT DOES NOT CHECK (do not mistake a pass here for "this is secure"):
 *   - DDL applied straight to the database over MCP or the dashboard. It never becomes a file, so no file check sees
 *     it. 239 such migrations once existed here (CLAUDE.md section 0A). Only rule 1 of that section stops it.
 *   - Edge functions deployed by hand. Most functions in supabase/functions/ are not declared in config.toml, so their
 *     real JWT setting lives only in Supabase. This reads the file, not the project.
 *   - Whether a gate is actually tight. `using (public.can_x())` passes even if can_x() returns true for everyone, and
 *     naming the wrong role in a policy passes too. This sees shape, never meaning.
 *   - Columns. Row security is row-level: a seat allowed to read a row receives every column of it.
 *   - Buckets created through the dashboard or the storage API rather than SQL.
 *   - Views without `security_invoker` (such a view reads its tables as the view's OWNER, bypassing row security).
 *     Deliberately out of scope - existing practice here omits it in at least one reviewed place, so a rule would
 *     misfire. The written rule in CLAUDE.md section 0B still covers views.
 *   - A table locked correctly today and opened by a later pull request that does not re-touch the original file.
 *   - SECURITY DEFINER function grants - that is scripts/lint-definer-grants.mjs, not duplicated here.
 *
 *   node scripts/lint-secure-by-default.mjs                      # files changed vs origin/main (what CI runs)
 *   node scripts/lint-secure-by-default.mjs --changed-since <ref>
 *   node scripts/lint-secure-by-default.mjs --all                # report over every migration, never fails
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const MIGRATIONS_DIR = "supabase/migrations";
const CONFIG_TOML = "supabase/config.toml";
const FUNCTIONS_DIR = "supabase/functions";

/**
 * Migrations stamped on or before this are the measured backlog, not this guard's business. Failing them would block
 * every unrelated pull request, and closing them is owner-decision work (docs/agent/RLS_EIGHT_OPEN_TABLES.md is one
 * table-by-table example of how much thought each one takes). The value is the last migration on main when this guard
 * was written: supabase/migrations/20261124033500_rls_close_eight_open_tables.sql. Never lower it.
 */
const CUTOFF = "20261124033500";

const OPEN_TABLE_EXCEPTIONS = ".github/open-table-exceptions.txt";
const PUBLIC_EDGE_FUNCTIONS = ".github/public-edge-functions.txt";

const args = process.argv.slice(2);
const all = args.includes("--all");
const sinceIdx = args.indexOf("--changed-since");
const since = sinceIdx >= 0 ? args[sinceIdx + 1] : "origin/main";

// ───────────────────────────── reviewed exception files ─────────────────────────────

/** `name: why` per line, `#` comments. A reason too short to be a review decision fails the guard. */
function readExceptions(relPath, what) {
  const abs = path.join(ROOT, relPath);
  if (!fs.existsSync(abs)) return new Map();
  const out = new Map();
  for (const [i, raw] of fs.readFileSync(abs, "utf8").split("\n").entries()) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^([a-z0-9_-]+)\s*:\s*(.+)$/i.exec(line);
    if (!m) {
      console.error(`secure-by-default guard: ${relPath} line ${i + 1} is not "${what}: why it is allowed"`);
      process.exit(1);
    }
    if (m[2].trim().length < 15) {
      console.error(`secure-by-default guard: the reason for ${m[1]} in ${relPath} is too short to be a review decision`);
      process.exit(1);
    }
    out.set(m[1].toLowerCase(), m[2].trim());
  }
  return out;
}

// ───────────────────────────── SQL reading ─────────────────────────────

/**
 * Top-level statements, with comments removed and the contents of quoted strings and dollar-quoted bodies left out of
 * consideration. Written as a scanner rather than `split(";")` because a function body or a `comment on ... is '...'`
 * string can contain a semicolon, a `--`, or the word `create table`, and any of those would otherwise be misread.
 */
function splitStatements(sql) {
  const statements = [];
  let buf = "";
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const two = sql.slice(i, i + 2);
    if (two === "--") {                                  // line comment: drop to end of line
      const nl = sql.indexOf("\n", i);
      i = nl === -1 ? n : nl;
      continue;
    }
    if (two === "/*") {                                  // block comment (PostgreSQL nests them)
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (sql.slice(i, i + 2) === "/*") { depth++; i += 2; }
        else if (sql.slice(i, i + 2) === "*/") { depth--; i += 2; }
        else i++;
      }
      buf += " ";
      continue;
    }
    if (sql[i] === "'") {                                // single-quoted string ('' escapes a quote)
      const start = i;
      i++;
      while (i < n) {
        if (sql[i] === "'" && sql[i + 1] === "'") { i += 2; continue; }
        if (sql[i] === "'") { i++; break; }
        i++;
      }
      // Kept verbatim so a message can name the bucket or the policy, but it was read as ONE string: a `;`, a `--`
      // or a `$$` inside it can no longer be mistaken for code.
      buf += sql.slice(start, i);
      continue;
    }
    const dollar = /^\$([a-zA-Z_][a-zA-Z0-9_]*)?\$/.exec(sql.slice(i));
    if (dollar) {                                        // dollar-quoted body: skip it whole
      const tag = dollar[0];
      const end = sql.indexOf(tag, i + tag.length);
      i = end === -1 ? n : end + tag.length;
      buf += " $body$ ";
      continue;
    }
    if (sql[i] === ";") { statements.push(buf); buf = ""; i++; continue; }
    buf += sql[i];
    i++;
  }
  if (buf.trim()) statements.push(buf);
  return statements.map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
}

/** `public."Foo"` → `foo`; anything in another schema → null (this guard is about the public schema). */
function publicTable(ref) {
  const cleaned = String(ref).trim().replace(/"/g, "").toLowerCase();
  if (!cleaned) return null;
  const parts = cleaned.split(".");
  if (parts.length === 1) return /^[a-z_][a-z0-9_$]*$/.test(parts[0]) ? parts[0] : null;
  if (parts.length === 2 && parts[0] === "public") return parts[1];
  return null;
}

/** Split on commas that are not inside (), [] or a quoted string. */
function splitTopLevel(s) {
  const out = [];
  let depth = 0, quote = false, buf = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) { buf += c; if (c === "'") quote = false; continue; }
    if (c === "'") { quote = true; buf += c; continue; }
    if (c === "(" || c === "[") depth++;
    if (c === ")" || c === "]") depth--;
    if (c === "," && depth === 0) { out.push(buf.trim()); buf = ""; continue; }
    buf += c;
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}

/** The balanced `( ... )` that starts at or after `from`; returns its inside, or null. */
function parenAfter(s, from) {
  const open = s.indexOf("(", from);
  if (open === -1) return null;
  let depth = 0, quote = false;
  for (let i = open; i < s.length; i++) {
    const c = s[i];
    if (quote) { if (c === "'") quote = false; continue; }
    if (c === "'") { quote = true; continue; }
    if (c === "(") depth++;
    else if (c === ")") { depth--; if (depth === 0) return s.slice(open + 1, i); }
  }
  return null;
}

const isOpenPredicate = (p) => {
  if (p === null || p === undefined) return false;
  let t = String(p).trim().toLowerCase();
  while (t.startsWith("(") && t.endsWith(")")) t = t.slice(1, -1).trim();
  return t === "true";
};

/** Role names after `from` / `to`. PUBLIC is the role every login inherits, `anon` is the logged-out one. */
const CLIENT_ROLES = new Set(["public", "anon", "authenticated"]);
const parseRoles = (s) =>
  splitTopLevel(String(s)).map((r) => r.trim().replace(/"/g, "").toLowerCase().replace(/^group\s+/, "")).filter(Boolean);

// ───────────────────────────── the migration scan ─────────────────────────────

/**
 * Facts gathered across EVERY changed post-cutoff migration together, so splitting "create the table" and "lock it"
 * across two files in one pull request is fine - what matters is that the pull request leaves nothing open.
 */
function scanMigrations(files) {
  const newTables = new Map();          // table -> file that creates it
  const rlsOn = new Set();
  const truncateRevoked = new Set();    // table -> TRUNCATE (or everything) revoked from authenticated
  const anonGrants = [];                // { table, file, roles }
  const openPolicies = [];              // { table, policy, file, why }
  const publicBuckets = [];             // { bucket, file, how }
  const allTablesGrants = [];           // { file, roles } - `grant ... on all tables in schema public to anon`

  for (const file of files) {
    const abs = path.join(ROOT, file);
    if (!fs.existsSync(abs)) continue;
    const raw = fs.readFileSync(abs, "utf8");
    for (const st of splitStatements(raw)) {
      scanStatement(st, file, { newTables, rlsOn, truncateRevoked, anonGrants, openPolicies, publicBuckets, allTablesGrants });
    }
  }
  return { newTables, rlsOn, truncateRevoked, anonGrants, openPolicies, publicBuckets, allTablesGrants };
}

function scanStatement(st, file, acc) {
  // ── create table ───────────────────────────────────────────────────────────
  const create = /^create\s+((?:global\s+|local\s+|temp\s+|temporary\s+|unlogged\s+)*)table\s+(?:if\s+not\s+exists\s+)?([a-z0-9_."]+)/i.exec(st);
  if (create) {
    // A temp table lives for one session: it is scratch space inside a migration, not something anyone can reach later.
    if (/\b(temp|temporary)\b/i.test(create[1])) return;
    const t = publicTable(create[2]);
    if (t && !acc.newTables.has(t)) acc.newTables.set(t, file);
    return;
  }

  // ── alter table ... enable row level security ──────────────────────────────
  const rls = /^alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?([a-z0-9_."]+)\s+enable\s+row\s+level\s+security/i.exec(st);
  if (rls) {
    const t = publicTable(rls[1]);
    if (t) acc.rlsOn.add(t);
    return;
  }

  // ── revoke / grant ─────────────────────────────────────────────────────────
  const dcl = /^(revoke|grant)\s+([\s\S]*?)\s+(?:on)\s+([\s\S]*?)\s+(?:from|to)\s+([\s\S]+)$/i.exec(st);
  if (dcl) {
    const kind = dcl[1].toLowerCase();
    const privs = dcl[2].toLowerCase();
    let target = dcl[3].trim();
    const roles = parseRoles(dcl[4].replace(/\s+(cascade|restrict|with\s+grant\s+option|granted\s+by\s+\S+)\s*$/i, ""));
    // Only TABLE targets matter here. Functions are the definer guard's job; sequences and schemas are not tables.
    if (/^(all\s+)?(functions?|procedures?|routines?|sequences?|schema|database|type|domain|language|foreign)\b/i.test(target)) return;
    const everyTable = /^all\s+tables\s+in\s+schema\s+public\b/i.test(target);
    target = target.replace(/^table\s+/i, "");
    const tables = everyTable ? [] : splitTopLevel(target).map(publicTable).filter(Boolean);
    const coversTruncate = /^all\b/.test(privs.trim()) || /\btruncate\b/.test(privs);

    if (kind === "revoke") {
      if (roles.includes("authenticated") && coversTruncate) for (const t of tables) acc.truncateRevoked.add(t);
      return;
    }
    const openRoles = roles.filter((r) => r === "anon" || r === "public");
    if (!openRoles.length) return;
    if (everyTable) acc.allTablesGrants.push({ file, roles: openRoles });
    else for (const t of tables) acc.anonGrants.push({ table: t, file, roles: openRoles });
    return;
  }

  // ── create policy ──────────────────────────────────────────────────────────
  const pol = /^create\s+policy\s+("?[a-z0-9_ -]+?"?)\s+on\s+([a-z0-9_."]+)\b([\s\S]*)$/i.exec(st);
  if (pol) {
    const name = pol[1].replace(/"/g, "").trim();
    const table = publicTable(pol[2]);
    if (!table) return;
    const rest = pol[3];
    const toM = /\bto\s+([a-z0-9_",\s]+?)(?=\s+using\b|\s+with\s+check\b|$)/i.exec(rest);
    // No `to` clause means PUBLIC, which every login - including anon - inherits.
    const roles = toM ? parseRoles(toM[1]) : ["public"];
    const reachesClients = roles.some((r) => CLIENT_ROLES.has(r));
    const usingM = /\busing\b/i.exec(rest);
    const checkM = /\bwith\s+check\b/i.exec(rest);
    const usingP = usingM ? parenAfter(rest, usingM.index) : null;
    const checkP = checkM ? parenAfter(rest, checkM.index) : null;
    if (/^authenticated_all$/i.test(name)) {
      acc.openPolicies.push({ table, policy: name, file, why: "named authenticated_all" });
    } else if (reachesClients && (isOpenPredicate(usingP) || isOpenPredicate(checkP))) {
      const which = [isOpenPredicate(usingP) ? "using (true)" : null, isOpenPredicate(checkP) ? "with check (true)" : null]
        .filter(Boolean).join(" and ");
      acc.openPolicies.push({ table, policy: name, file, why: `${which} for ${roles.join(", ")}` });
    }
    return;
  }

  // ── storage buckets ────────────────────────────────────────────────────────
  if (/^insert\s+into\s+storage\.buckets\b/i.test(st)) {
    const cols = parenAfter(st, /storage\.buckets/i.exec(st).index);
    const valuesAt = /\bvalues\b/i.exec(st);
    if (cols && valuesAt) {
      const names = splitTopLevel(cols).map((c) => c.replace(/"/g, "").trim().toLowerCase());
      const pubAt = names.indexOf("public");
      const idAt = names.indexOf("id") >= 0 ? names.indexOf("id") : names.indexOf("name");
      if (pubAt >= 0) {
        let from = valuesAt.index;
        for (;;) {
          const tuple = parenAfter(st, from);
          if (tuple === null) break;
          const vals = splitTopLevel(tuple);
          if (vals.length === names.length && /^true$/i.test(String(vals[pubAt]).trim())) {
            const bucket = idAt >= 0 ? String(vals[idAt]).replace(/'/g, "").trim() : "(unnamed)";
            acc.publicBuckets.push({ bucket, file, how: "inserted with public = true" });
          }
          const open = st.indexOf("(", from);
          const close = open === -1 ? -1 : open + 1 + tuple.length;
          if (close === -1 || close >= st.length) break;
          from = close;
          if (!/^\s*,/.test(st.slice(from))) break;    // the VALUES list has ended
        }
      }
    }
    // `on conflict (id) do update set public = true` reopens a bucket just as effectively.
    if (/\bon\s+conflict\b[\s\S]*\bset\b[\s\S]*\bpublic\s*=\s*true\b/i.test(st)) {
      acc.publicBuckets.push({ bucket: "(on conflict)", file, how: "on conflict ... set public = true" });
    }
    return;
  }
  if (/^update\s+storage\.buckets\b[\s\S]*\bset\b[\s\S]*\bpublic\s*=\s*true\b/i.test(st)) {
    acc.publicBuckets.push({ bucket: "(update)", file, how: "update storage.buckets set public = true" });
  }
}

// ───────────────────────────── supabase/config.toml ─────────────────────────────

/** `[functions.<slug>]` sections and the verify_jwt each one declares. */
function parseFunctionJwt(toml) {
  const out = new Map();
  let slug = null;
  for (const raw of String(toml).split("\n")) {
    const line = raw.replace(/#.*$/, "").trim();
    const header = /^\[\s*functions\s*\.\s*"?([a-z0-9_-]+)"?\s*\]$/i.exec(line);
    if (header) { slug = header[1].toLowerCase(); if (!out.has(slug)) out.set(slug, null); continue; }
    if (/^\[/.test(line)) { slug = null; continue; }
    if (!slug) continue;
    const kv = /^verify_jwt\s*=\s*(true|false)\b/i.exec(line);
    if (kv) out.set(slug, kv[1].toLowerCase() === "true");
  }
  return out;
}

// ───────────────────────────── which files to read ─────────────────────────────

const git = (a) => {
  try { return execFileSync("git", a, { cwd: ROOT, encoding: "utf8" }); } catch { return null; }
};

/**
 * Files this change adds or modifies: the union of three views, so the guard gives the same answer in CI (which sees
 * commits) and on a developer's machine (where the file may not be committed yet).
 */
function changedFiles() {
  const committed = git(["diff", "--name-only", "--diff-filter=AM", `${since}...HEAD`]);
  if (committed === null) {
    console.error(`secure-by-default guard: could not diff against ${since}; run with --all or pass --changed-since`);
    process.exit(1);
  }
  const working = git(["diff", "--name-only", "--diff-filter=AM", since]) ?? "";
  const untracked = git(["ls-files", "--others", "--exclude-standard"]) ?? "";
  return [...new Set([...committed.split("\n"), ...working.split("\n"), ...untracked.split("\n")].map((s) => s.trim()).filter(Boolean))];
}

const migrationVersion = (file) => (/(\d{14})/.exec(path.basename(file))?.[1] ?? null);
const isMigration = (f) => /^supabase\/migrations\/.+\.sql$/.test(f);
const afterCutoff = (f) => {
  const v = migrationVersion(f);
  return v !== null && v > CUTOFF;
};

/** New edge-function folders this change adds, which a merge does NOT deploy unless config.toml declares them. */
function undeclaredNewFunctions(changed, declared) {
  const slugs = new Set();
  for (const f of changed) {
    const m = new RegExp(`^${FUNCTIONS_DIR}/([a-z0-9_-]+)/`).exec(f);
    if (m && m[1] !== "_shared" && !declared.has(m[1].toLowerCase())) slugs.add(m[1]);
  }
  // Only folders that are genuinely new, not an edit to an existing function.
  return [...slugs].filter((s) => {
    const onBase = git(["ls-tree", "--name-only", `${since}`, `${FUNCTIONS_DIR}/${s}/`]);
    return !onBase || !onBase.trim();
  });
}

// ───────────────────────────── run ─────────────────────────────

const openTableExceptions = readExceptions(OPEN_TABLE_EXCEPTIONS, "table_name");
const publicEdgeFunctions = readExceptions(PUBLIC_EDGE_FUNCTIONS, "function-slug");

const changed = all ? [] : changedFiles();
const migrationFiles = all
  ? fs.readdirSync(path.join(ROOT, MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort().map((f) => `${MIGRATIONS_DIR}/${f}`)
  : changed.filter((f) => isMigration(f) && afterCutoff(f));

const scan = scanMigrations(migrationFiles);
const failures = [];
const add = (rule, where, what, fix) => failures.push({ rule, where, what, fix });

for (const [table, file] of scan.newTables) {
  if (!scan.rlsOn.has(table)) {
    add("row security is off", `${file}  ->  ${table}`,
        "a new table that any signed-in login can read and write through the API, whatever the screens allow",
        `alter table public.${table} enable row level security;`);
  }
  if (!scan.truncateRevoked.has(table)) {
    add("TRUNCATE not revoked", `${file}  ->  ${table}`,
        "row security does not apply to TRUNCATE, so a policy alone would not stop a signed-in login emptying the table",
        `revoke all on public.${table} from public, anon, authenticated;   -- then grant back only what is needed`);
  }
}
for (const g of scan.anonGrants) {
  if (!scan.newTables.has(g.table)) continue;
  add("granted to anon or PUBLIC", `${g.file}  ->  ${g.table}`,
      `a new table reachable by ${g.roles.join(", ")} (a logged-out caller inherits PUBLIC)`,
      `revoke all on public.${g.table} from public, anon;`);
}
for (const g of scan.allTablesGrants) {
  add("granted to anon or PUBLIC", `${g.file}  ->  all tables in schema public`,
      `every table in the schema handed to ${g.roles.join(", ")}`,
      "grant on the specific tables that need it instead");
}
for (const p of scan.openPolicies) {
  if (!scan.newTables.has(p.table)) continue;          // closing an OLD table this way is the opposite problem
  if (openTableExceptions.has(p.table)) continue;
  add("any signed-in login can do anything", `${p.file}  ->  ${p.table} (policy ${p.policy})`,
      `${p.why} - on a new table this is not allowed`,
      `write one policy per command, each gated on the roles that need it; or, if every signed-in login really must ` +
      `read it, add a line to ${OPEN_TABLE_EXCEPTIONS}: "${p.table}: <why>"`);
}
for (const b of scan.publicBuckets) {
  add("public storage bucket", `${b.file}  ->  ${b.bucket}`,
      `${b.how} - a public bucket serves its files to anyone with the URL, with no login`,
      "create it with public = false and hand out signed URLs instead");
}

let declaredJwt = new Map();
const configChanged = all || changed.includes(CONFIG_TOML);
if (configChanged && fs.existsSync(path.join(ROOT, CONFIG_TOML))) {
  declaredJwt = parseFunctionJwt(fs.readFileSync(path.join(ROOT, CONFIG_TOML), "utf8"));
  for (const [slug, verify] of declaredJwt) {
    if (verify === false && !publicEdgeFunctions.has(slug)) {
      add("edge function answers without a login", `${CONFIG_TOML}  ->  ${slug}`,
          "verify_jwt = false means anyone on the internet can call it",
          `set verify_jwt = true; or, if it must be public (a webhook, say), add a line to ${PUBLIC_EDGE_FUNCTIONS}: ` +
          `"${slug}: <why>" and say so in the pull request description for the owner to approve`);
    }
  }
}

if (all) {
  const below = migrationFiles.filter((f) => !afterCutoff(f)).length;
  console.log(`secure-by-default guard (--all, report only): ${failures.length} finding(s) across ${migrationFiles.length} ` +
              `migration files (${below} of them stamped on or before the cutoff ${CUTOFF}, which CI never fails).`);
  const byRule = new Map();
  for (const f of failures) byRule.set(f.rule, (byRule.get(f.rule) ?? 0) + 1);
  for (const [rule, count] of [...byRule].sort((a, b) => b[1] - a[1])) console.log(`  ${String(count).padStart(4)}  ${rule}`);
  console.log("");
  for (const f of failures.slice(0, 60)) console.log(`  [${f.rule}] ${f.where}`);
  if (failures.length > 60) console.log(`  … and ${failures.length - 60} more (every rule is counted above)`);
  process.exit(0);
}

if (failures.length) {
  console.error("secure-by-default guard FAILED.\n");
  console.error("Anything new is locked in the pull request that builds it (CLAUDE.md section 0B). Nothing is left open");
  console.error("\"to lock later\": closing a table afterwards needs an owner decision per table, and about half this");
  console.error("schema is already waiting for one.\n");
  for (const f of failures) {
    console.error(`  ${f.rule}`);
    console.error(`    ${f.where}`);
    console.error(`    why it matters: ${f.what}`);
    console.error(`    fix:            ${f.fix}\n`);
  }
  console.error("Also state in the pull request description, in plain words, who can read and who can write each new");
  console.error("thing, and how that was tested with real roles.");
  process.exit(1);
}

const notes = [];
if (configChanged) {
  const undeclared = undeclaredNewFunctions(changed, declaredJwt);
  if (undeclared.length) {
    notes.push(`NOTE: new edge function(s) not declared in ${CONFIG_TOML}: ${undeclared.join(", ")}. A merge does not ` +
               `deploy them, so their real JWT setting lives only in Supabase and this guard cannot see it.`);
  }
}
console.log(`secure-by-default guard: OK — ${migrationFiles.length} changed migration file(s) after the cutoff ${CUTOFF}, ` +
            `${scan.newTables.size} new table(s), every one locked in this pull request ` +
            `(reviewed exceptions: ${openTableExceptions.size} table(s), ${publicEdgeFunctions.size} public function(s)).`);
for (const n of notes) console.log(n);
