// The guided-visit migration (database half of Slice 2), pinned against the files themselves. The behaviour is proven on a
// throwaway PostgreSQL cluster by scripts/verify-walkthrough-visit-sql.sh; this test is the cheap guard that runs in CI with no
// database: the secure-by-default shape, the interface names the Visit-UI chat wires to, the text rules, and the contract rule that
// no Slice 2 file spells a 14-digit stamp (stamps live in file names only).
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = process.cwd();
const read = (p) => readFileSync(join(root, p), "utf8");
const MIG_DIR = join(root, "supabase/migrations");
const MIG_NAME = readdirSync(MIG_DIR).find((f) => f.endsWith("_walkthrough_visit.sql"));
const MIG = read(`supabase/migrations/${MIG_NAME}`);
const SQL = MIG.replace(/--[^\n]*/g, ""); // no comments, so a word in a comment cannot satisfy or break a check
const ROLLBACK_NAME = readdirSync(join(root, "supabase/rollbacks")).find((f) => f.endsWith("_rollback_walkthrough_visit.sql"));
const ROLLBACK = read(`supabase/rollbacks/${ROLLBACK_NAME}`);

const SEVEN = [
  ["visit_get", "(p_walkthrough_id uuid)"],
  ["visit_steps_get", "()"],
  ["visit_step_mark", "(p_walkthrough_id uuid, p_step_no integer, p_action text,"],
  ["visit_skip_arrival", "(p_walkthrough_id uuid, p_reason text)"],
  ["visit_skip_departure", "(p_walkthrough_id uuid, p_reason text)"],
  ["visit_set_location", "(p_walkthrough_id uuid, p_which text, p_result text,"],
  ["visit_set_over_reason", "(p_walkthrough_id uuid, p_reason_code text, p_reason_text text default null)"],
];
const TABLES = ["overseer_visit_step", "walkthrough_visit", "walkthrough_visit_step"];

describe("walkthrough visit migration: files", () => {
  it("the migration and its rollback exist, and the rollback has the same stamp", () => {
    expect(MIG_NAME).toMatch(/^\d{14}_walkthrough_visit\.sql$/);
    expect(ROLLBACK_NAME).toBe(`${MIG_NAME.slice(0, 14)}_rollback_walkthrough_visit.sql`);
  });

  it("no Slice 2 file text spells a 14-digit stamp (contract section 0: stamps live in file names)", () => {
    const files = [
      `supabase/migrations/${MIG_NAME}`, `supabase/rollbacks/${ROLLBACK_NAME}`, "scripts/verify-walkthrough-visit-sql.sh",
      "supabase/tests/visit/00_local_fixture.sql", "supabase/tests/visit/01_proof.sql", "supabase/tests/visit/02_live_rolled_back_proof.sql",
      "supabase/tests/visit/03_live_shape_fixture.sql", "supabase/tests/visit/04_live_fixture.sql", "supabase/tests/visit/05_live_sim_seed.sql",
      "supabase/tests/visit/assemble_live_batch.sh", "supabase/tests/visit/06_live_baseline.sql", "supabase/tests/visit/07_rollback_snapshot.sql",
      "supabase/tests/visit/ascii_fold.py", "supabase/tests/visit/08_nbsp_regex_equivalence.sql",
    ];
    for (const f of files) expect(read(f).match(/(?<!\d)\d{14}(?!\d)/g), f).toBeNull();
  });
});

describe("walkthrough visit migration: the live batch files", () => {
  const strip = (t) => t.replace(/--[^\n]*/g, "");
  const PROOF = read("supabase/tests/visit/02_live_rolled_back_proof.sql");
  const FIXTURE = read("supabase/tests/visit/04_live_fixture.sql");
  const ASSEMBLER = read("supabase/tests/visit/assemble_live_batch.sh");

  it("the live proof is pure SQL: no psql command and no transaction statement, so the batch can embed it", () => {
    expect(PROOF).not.toMatch(/^\\/m);
    expect(strip(PROOF)).not.toMatch(/^\s*(begin|commit|rollback)\s*;/im);
    expect(strip(PROOF).trimEnd().endsWith("end $$;")).toBe(true);
    expect(PROOF).toMatch(/raise exception E'\\n%\\nRESULT: % PASS, % FAIL'/);
  });

  it("the live proof uses the fixture's login when the fixture ran, and still stops with SETUP when there is no overseer", () => {
    expect(PROOF).toContain("current_setting('proof_t.only_uid', true)");
    expect(PROOF).toContain("SETUP: no active home_overseer");
  });

  it("the batch fixture writes exactly one role row and home-access rows, deletes nothing, touches no profile / facility / auth row", () => {
    const f = strip(FIXTURE);
    expect([...f.matchAll(/insert into (public\.\w+)/g)].map((m) => m[1]).sort()).toEqual(["public.functional_assignment", "public.user_facility_access"]);
    expect(f).not.toMatch(/\b(delete|update|truncate|drop|alter)\b/i);
    expect(f).not.toMatch(/auth\.users|insert into public\.(user_profile|facility)\b/i);
    expect(f).toContain("not exists (select 1 from public.functional_assignment");
    expect(f).toContain("not exists (select 1 from public.user_facility_access");
    expect(f).toContain("home_overseer");
  });

  it("the live baseline is one read-only SELECT: no statement that changes anything", () => {
    const b = strip(read("supabase/tests/visit/06_live_baseline.sql"));
    expect(b.trim().startsWith("with snap(kind, item) as (")).toBe(true);
    expect(b).not.toMatch(/\b(insert|update|delete|truncate|drop|alter|create|grant|revoke|copy|call|do|perform|set|reset|begin|commit|rollback|lock|vacuum|analyze|notify|execute)\b\s/i);
    expect((b.match(/;/g) || []).length).toBe(0);
  });

  it("the assembler reads Slice 1 core and S1 by git show from named commits, embeds the visit migration and the proof, and spells no stamp", () => {
    expect(ASSEMBLER).toContain('CORE_COMMIT="${CORE_COMMIT:-fa7b7fcfa7855acb549ea97da034f51d9c85e9ca}"');
    expect(ASSEMBLER).toContain('S1_RULES_COMMIT="${S1_RULES_COMMIT:-b723fa15a366e5869e7dff1b6523dda08b84dbca}"');
    expect(ASSEMBLER).toMatch(/g show "\$CORE_COMMIT:\$core_path"/);
    expect(ASSEMBLER).toMatch(/g show "\$S1_RULES_COMMIT:\$s1_path"/);
    for (const seg of ["core=", "s1_rules=", "visit=", "fn_check=", "fixture=", "proof="]) expect(ASSEMBLER).toContain(seg);
    expect(ASSEMBLER).not.toMatch(/\b(curl|psql|supabase|apply_migration)\b.*\b(http|db push)\b/);
  });
});

describe("walkthrough visit migration: the live batch is ASCII only", () => {
  // The batch is sent by retyping it through a connector; every non-ASCII character (U+2500 in comments, a literal U+00A0) is a place a
  // retype goes wrong. The visit migration and the proof/fixture are ASCII in the repository; Slice 1 core and S1 (other commits) are folded
  // by ascii_fold.py inside the assembler, which refuses unless only comments changed and then scans the whole batch.
  const nonAscii = (t) => [...t].filter((ch) => ch.codePointAt(0) > 127).map((ch) => "U+" + ch.codePointAt(0).toString(16).toUpperCase().padStart(4, "0"));

  it("the visit migration, the live proof and the live fixture contain zero non-ASCII characters", () => {
    for (const f of [`supabase/migrations/${MIG_NAME}`, "supabase/tests/visit/02_live_rolled_back_proof.sql", "supabase/tests/visit/04_live_fixture.sql", "supabase/tests/visit/08_nbsp_regex_equivalence.sql"])
      expect(nonAscii(read(f)), f).toEqual([]);
  });

  it("the live proof tests the same blank rule with chr(160), not a literal U+00A0", () => {
    const proof = read("supabase/tests/visit/02_live_rolled_back_proof.sql");
    expect(proof).toContain("foreach b in array array['', ' ', E'\\t', E'\\n', chr(160), E' \\t\\n' || chr(160) || ' '] loop");
  });

  it("the equivalence test keeps the OLD escape form as a frozen reference (three escapes, in code) and the harness runs it against the migration", () => {
    const eq = read("supabase/tests/visit/08_nbsp_regex_equivalence.sql");
    expect(eq.split(String.fromCharCode(92) + "u00a0").length - 1).toBe(3);
    expect(read("scripts/verify-walkthrough-visit-sql.sh")).toContain("08_nbsp_regex_equivalence.sql");
  });

  it("the assembler refuses a batch that spells a backslash-u escape (the connector would change its length)", () => {
    expect(read("supabase/tests/visit/assemble_live_batch.sh")).toContain("backslash-u");
  });

  it("the assembler folds core and S1 with ascii_fold.py and refuses a batch with any non-ASCII byte", () => {
    const a = read("supabase/tests/visit/assemble_live_batch.sh");
    expect(a).toMatch(/ascii_fold\.py" fold "\$W\/core_raw\.sql" "\$W\/core\.sql"/);
    expect(a).toMatch(/ascii_fold\.py" fold "\$W\/s1_rules_raw\.sql" "\$W\/s1_rules\.sql"/);
    expect(a).toMatch(/grep -q -P '\[\^\\x00-\\x7F\]' "\$OUT"/);
  });

  // When LIVE_BATCH_PATH points at an assembled batch (built with GUARD_BUILD; the commits it reads are not in every clone), it must be pure ASCII.
  const BATCH = process.env.LIVE_BATCH_PATH;
  it.skipIf(!BATCH || !existsSync(BATCH))("an assembled batch (LIVE_BATCH_PATH) has zero non-ASCII bytes", () => {
    const bytes = readFileSync(BATCH);
    expect([...bytes].filter((b) => b > 127).length).toBe(0);
  });

  // ascii_fold.py itself: it must refuse a U+2500 that is not inside a comment. Needs python3; skipped when it is not installed.
  const py = spawnSync("python3", ["--version"]);
  const FOLD = join(root, "supabase/tests/visit/ascii_fold.py");
  const fold = (text) => {
    const dir = mkdtempSync(join(tmpdir(), "fold-"));
    writeFileSync(join(dir, "in.sql"), text, "utf8");
    return spawnSync("python3", [FOLD, "fold", join(dir, "in.sql"), join(dir, "out.sql")]).status;
  };
  it.skipIf(py.error || py.status !== 0)("ascii_fold.py accepts U+2500 in a comment and refuses it in a string, in code and in a hint text", () => {
    expect(fold("select 1; -- a \u2500\u2500 b\n")).toBe(0);
    expect(fold("select 'a\u2500b';\n")).toBe(1);
    expect(fold("select 1 \u2500 2;\n")).toBe(1);
    expect(fold("select $hint$ -- \u2500 $hint$;\n")).toBe(1);
    expect(fold("select 1; -- \u00a0\n")).toBe(1);
  });
});

describe("walkthrough visit migration: secure by default (CLAUDE.md section 0B)", () => {
  it.each(TABLES)("%s: row security on, nothing for PUBLIC / anon / authenticated, no policy", (t) => {
    expect(SQL).toContain(`alter table public.${t} enable row level security;`);
    expect(SQL).toContain(`revoke all on public.${t} from public, anon, authenticated;`);
    expect(SQL).not.toMatch(new RegExp(`create policy[^;]*public\\.${t}`, "i"));
  });

  it("grants nothing to anon or PUBLIC and never to a table", () => {
    expect(SQL).not.toMatch(/grant\s+(?!execute)[^;]*\bto\b/i);
    expect(SQL).not.toMatch(/grant\s+execute[^;]*to\s+(anon|public)\b/i);
  });

  it.each(SEVEN)("%s is SECURITY DEFINER with a fixed search_path, PUBLIC and anon revoked, authenticated granted", (name, args) => {
    const start = SQL.indexOf(`create or replace function public.${name}(`);
    expect(start, name).toBeGreaterThan(-1);
    const body = SQL.slice(start, SQL.indexOf("end $$;", start));
    expect(body).toContain(args);
    expect(body).toMatch(/security definer set search_path = public/);
    expect(SQL).toMatch(new RegExp(`revoke all on function public\\.${name}\\([^)]*\\) from public, anon;`));
    expect(SQL).toMatch(new RegExp(`grant execute on function public\\.${name}\\([^)]*\\) to authenticated;`));
  });

  it("every internal function and trigger function is revoked from PUBLIC, anon and authenticated", () => {
    const internal = [...SQL.matchAll(/create or replace function public\.(walkthrough_visit__\w+)\(/g)].map((m) => m[1]);
    expect(internal.length).toBeGreaterThanOrEqual(10);
    for (const n of internal) expect(SQL, n).toMatch(new RegExp(`revoke all on function public\\.${n}\\([^)]*\\) from public, anon, authenticated;`));
  });

  it("the caller rule: may-they is the real auth.uid(), who is effective_actor_uuid", () => {
    expect(SQL).toMatch(/overseer_id = auth\.uid\(\)/);
    expect(SQL).toMatch(/effective_actor_uuid\(w\.overseer_id\)/);
    expect(SQL).not.toMatch(/overseer_id = public\.effective_actor_uuid\(auth\.uid\(\)\)/);
  });

  it("uses Pacific dates, never the UTC date (CLAUDE.md architecture rule 10)", () => {
    expect(SQL).toMatch(/at time zone 'America\/Los_Angeles'/);
    expect(SQL).not.toMatch(/current_date|now\(\)::date|current_timestamp::date|toISOString/i);
  });
});

describe("walkthrough visit migration: rules", () => {
  it("allowed minutes are the exact numeric 360 / home count, with a zero count treated as one", () => {
    expect(SQL).toMatch(/select greatest\(count\(\*\), 1\) into v_n from public\.overseer__my_homes\(\)/);
    expect(SQL).toContain("360::numeric / v_n");
    expect(SQL).not.toMatch(/\bround\(|\bceil(ing)?\(/i);
  });

  it("the over rule is the integer cross-multiplied form, strictly greater, in both the trigger and the read", () => {
    const rule = "* v.home_count > (360 + v.grace_minutes * v.home_count) * 60000000";
    expect(SQL.split(rule).length - 1).toBe(2);
    expect(SQL).not.toMatch(/>=\s*\(360/);
  });

  it("reason codes: the five stored values, four picker values, and the late-code CHECK in the contract's form", () => {
    expect(SQL).toContain("reason_code in ('licensing_visit', 'resident_emergency_awol', 'staff_shortage', 'other', 'forgot_to_check_out')");
    expect(SQL).toContain("p_reason_code not in ('licensing_visit', 'resident_emergency_awol', 'staff_shortage', 'other')");
    expect(SQL).toContain("check ((coalesce(reason_code, '') = 'forgot_to_check_out') = late_checkout)");
  });

  it("blank text means any whitespace including U+00A0, built with chr(160): no backslash-u escape and no invisible character in the file", () => {
    expect(SQL).toContain("'[\\s' || chr(160) || ']'");
    expect(SQL).toContain("'^[\\s' || chr(160) || ']+|[\\s' || chr(160) || ']+$'");
    // the connector that carries the live batch turns the six characters backslash-u-0-0-a-0 into one real character, so no file in the batch may spell a backslash-u escape
    expect(MIG.includes(String.fromCharCode(92) + "u")).toBe(false);
    expect(MIG).not.toContain(" ");
    expect(MIG).not.toMatch(/[​‌‍﻿]/);
  });

  it("error texts use straight quotes only", () => {
    expect(MIG).not.toMatch(/[‘’“”]/);
    expect(SQL).toContain("Add a few words for \"other\" before you check out.");
  });

  it("location results are saved and location_off only", () => {
    expect(SQL).toContain("p_result not in ('saved', 'location_off')");
    expect(SQL).not.toMatch(/'recorded'/);
    expect(SQL).toMatch(/p_which = 'departure' and v\.departure_at is null/);
  });

  it("photo skips need 10 characters after trimming, 500 at most; Practice still refuses a short reason", () => {
    expect(SQL.split("char_length(public.walkthrough_visit__trim(p_reason)) < 10").length - 1).toBe(2);
    expect(SQL.split("char_length(p_reason) > 500").length - 1).toBe(2);
    const practiceAt = SQL.indexOf("if w.is_practice then", SQL.indexOf("function public.visit_skip_arrival"));
    const shortAt = SQL.indexOf("< 10", SQL.indexOf("function public.visit_skip_arrival"));
    expect(shortAt).toBeGreaterThan(-1);
    expect(shortAt).toBeLessThan(practiceAt);
  });

  it("the grace is read from the S1 rule at arrival and is not seeded here", () => {
    expect(SQL).toContain("r.key = 'visit_grace_minutes'");
    expect(SQL).not.toMatch(/insert into public\.overseer_rule/i);
    expect(SQL).not.toMatch(/update public\.overseer_rule/i);
  });

  it("the switch is page_open.visit_guide, true only", () => {
    expect(SQL).toContain("'page_open.visit_guide'");
    expect(SQL).toContain("= 'true'");
  });

  it("does not touch Slice 1: no redefinition of any walkthrough_* / overseer_* function, no change to walkthrough columns", () => {
    expect(SQL).not.toMatch(/create or replace function public\.(walkthrough_(start|stamp_arrival|stamp_departure|submit|save_answers|get|list_for_home|items_list)|overseer_)/);
    expect(SQL).not.toMatch(/alter table public\.walkthrough\b(?!_)/i);
    expect(SQL).not.toMatch(/\bdrop\s+(table|function|column|schema)\b/i);
  });

  it("scope: no step tasks, no leadership read, no cron job, no email in this migration", () => {
    expect(SQL).not.toMatch(/insert into public\.task\b|cron\.schedule|overseer_urgent_outbox|resend|pingram/i);
    expect(SQL).toMatch(/create or replace function public\.visit_steps_get\(\)[\s\S]*overseer__is_overseer\(\) or public\.overseer__is_leadership\(\)/);
  });
});

describe("walkthrough visit migration: step texts and rollback", () => {
  it("five steps, keys in the contract's order, step 4 says 'your allowed time'", () => {
    const keys = [...SQL.matchAll(/\(\d, '(\w+)', '[^']+', \$hint\$/g)].map((m) => m[1]);
    expect(keys).toEqual(["greeting", "walkthrough", "caregiver_huddle", "encourage_and_train", "write_and_send"]);
    const step4 = SQL.match(/\(4, 'encourage_and_train'[\s\S]*?\$hint\$([\s\S]*?)\$hint\$/)[1];
    expect(step4).toContain("your allowed time");
  });

  // The contract is a handed-over document, not a repo file, and is never committed. When SLICE2_CONTRACT_V15_PATH points at it, each of the
  // five step texts in the migration ($hint$ ... $hint$) must appear in it as a substring, after every run of whitespace in both sides is
  // collapsed to one space. Titles and keys are NOT compared here (keys and order are pinned above; titles by the SQL proof against the contract).
  const CONTRACT = process.env.SLICE2_CONTRACT_V15_PATH;
  it.skipIf(!CONTRACT || !existsSync(CONTRACT))("each step text appears in the contract (whitespace collapsed); runs only when SLICE2_CONTRACT_V15_PATH points at the file", () => {
    const contract = readFileSync(CONTRACT, "utf8");
    const mine = [...SQL.matchAll(/\(\d, '\w+', '[^']+', \$hint\$([\s\S]*?)\$hint\$/g)].map((m) => m[1]);
    expect(mine).toHaveLength(5);
    for (const t of mine) expect(contract.replace(/\s+/g, " ")).toContain(t.replace(/\s+/g, " "));
  });

  it("the rollback drops every table, function and trigger the migration creates", () => {
    for (const t of TABLES) expect(ROLLBACK).toContain(`drop table if exists public.${t};`);
    for (const [name] of SEVEN) expect(ROLLBACK).toMatch(new RegExp(`drop function if exists public\\.${name}\\(`));
    for (const n of [...SQL.matchAll(/create or replace function public\.(walkthrough_visit__\w+)\(/g)].map((m) => m[1]))
      expect(ROLLBACK, n).toMatch(new RegExp(`drop function if exists public\\.${n}\\(`));
    for (const trg of [...SQL.matchAll(/create trigger (\w+)/g)].map((m) => m[1])) expect(ROLLBACK, trg).toContain(`drop trigger if exists ${trg} on`);
  });

  // Order pins. A table cannot be dropped while a function takes its row type, and the tables' CHECKs call __blank / __trim, so the
  // order is part of the rollback. The real proof is scripts/verify-walkthrough-visit-sql.sh (rollback once in one transaction, catalog
  // equal to the pre-migration catalog); these cases keep the order from being edited back without anyone noticing.
  const at = (re) => { const m = ROLLBACK.match(re); expect(m, String(re)).not.toBeNull(); return m.index; };
  const firstTable = Math.min(...TABLES.map((t) => at(new RegExp(`drop table if exists public\\.${t};`))));
  const lastTable = Math.max(...TABLES.map((t) => at(new RegExp(`drop table if exists public\\.${t};`))));

  it("rollback order: every function that takes or returns the table's row type is dropped BEFORE the tables", () => {
    // walkthrough_visit__json takes public.walkthrough_visit. Find every function in the migration whose signature names a table of
    // this migration as a type, so a future one cannot be missed.
    const sigs = [...SQL.matchAll(/create or replace function public\.(\w+)\(([^)]*)\)(?:\s+returns\s+([\w.]+))?/g)]
      .filter((m) => TABLES.some((t) => new RegExp(`public\\.${t}(?![\\w])`).test(m[2] + " " + (m[3] || ""))))
      .map((m) => m[1]);
    expect(sigs).toContain("walkthrough_visit__json");
    for (const n of sigs) expect(at(new RegExp(`drop function if exists public\\.${n}\\(`)), n).toBeLessThan(firstTable);
  });

  it("rollback order: __trim, __blank and __pacific_date are dropped AFTER the tables (the CHECKs call them)", () => {
    for (const n of ["walkthrough_visit__trim", "walkthrough_visit__blank", "walkthrough_visit__pacific_date"])
      expect(at(new RegExp(`drop function if exists public\\.${n}\\(`)), n).toBeGreaterThan(lastTable);
    // and the migration really does call __blank and __trim from table CHECKs, so this order is not decoration
    expect(SQL).toMatch(/check \(reason_code is distinct from 'other' or not public\.walkthrough_visit__blank/);
    expect(SQL).toMatch(/public\.walkthrough_visit__trim\(arrival_skip_reason\)/);
  });

  it("rollback order: triggers and the seven screen functions go before the tables; the file ends by reloading the API schema", () => {
    for (const trg of [...SQL.matchAll(/create trigger (\w+)/g)].map((m) => m[1]))
      expect(at(new RegExp(`drop trigger if exists ${trg} on`)), trg).toBeLessThan(firstTable);
    for (const [name] of SEVEN) expect(at(new RegExp(`drop function if exists public\\.${name}\\(`)), name).toBeLessThan(firstTable);
    expect(ROLLBACK.trim().split("\n").pop()).toBe("notify pgrst, 'reload schema';");
  });

  it("the throwaway-cluster script runs the rollback once in one transaction and compares the catalog to the pre-migration one", () => {
    const sh = read("scripts/verify-walkthrough-visit-sql.sh");
    expect(sh).toMatch(/rb -q -v ON_ERROR_STOP=1 -1 -f "\$ROLLBACK_FILE"/);
    expect(sh).toContain("snap_before");
    expect(sh).toContain("snap_after");
    expect(sh).toMatch(/\[ "\$ROLLBACK_DIFF" = "0" \]/);
  });
});
