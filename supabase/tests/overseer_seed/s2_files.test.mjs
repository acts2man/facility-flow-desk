// Overseer portal Slice 2 (S2) file checks. Plain node, no dependencies: node --test supabase/tests/overseer_seed/
// (vitest in this repo only collects src/** and supabase/functions/**, so these run with node:test.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const MIG = join(root, "supabase", "migrations");
const ROLL = join(root, "supabase", "rollbacks");
const TESTS = join(root, "supabase", "tests", "overseer_seed");

// Files S2 owns (by name, without the placeholder stamp).
const OWNED = ["walkthrough_item_force_urgent", "walkthrough_item_seed", "scorecard_item_seed"];
const owned = (dir) => readdirSync(dir).filter((f) => OWNED.some((n) => f.includes(n)));

test("no 14-digit stamp appears inside any file S2 owns (a stamp lives only in a file name)", () => {
  const files = [
    ...owned(MIG).map((f) => join(MIG, f)),
    ...owned(ROLL).map((f) => join(ROLL, f)),
    ...readdirSync(TESTS, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath ?? e.path, e.name)),
  ];
  assert.ok(files.length >= 3);
  for (const f of files) {
    assert.doesNotMatch(readFileSync(f, "utf8"), /(?<!\d)\d{14}(?!\d)/, f);
  }
});

test("force_urgent migration: column, trigger and grants as the contract says", () => {
  const f = owned(MIG).find((n) => n.includes("force_urgent"));
  assert.ok(f, "force_urgent migration exists");
  const sql = readFileSync(join(MIG, f), "utf8");
  assert.match(sql, /add column if not exists force_urgent boolean not null default false/);
  assert.match(sql, /create trigger trg_walkthrough_answer_force_urgent\s+before insert or update on public\.walkthrough_answer/);
  assert.match(sql, /security definer set search_path = public/);
  assert.match(sql, /revoke all on function public\.walkthrough_answer_force_urgent\(\) from public, anon/);
  assert.match(sql, /new\.status in \('needs_attention', 'not_met'\)/);
  assert.doesNotMatch(sql, /create or replace function public\.(walkthrough_save_answers|walkthrough_submit|task_walkthrough_item_guard)/);
});

test("force_urgent rollback undoes exactly what the migration did", () => {
  const f = owned(ROLL).find((n) => n.includes("force_urgent"));
  assert.ok(f, "rollback exists");
  const sql = readFileSync(join(ROLL, f), "utf8");
  assert.match(sql, /drop trigger if exists trg_walkthrough_answer_force_urgent/);
  assert.match(sql, /drop function if exists public\.walkthrough_answer_force_urgent\(\)/);
  assert.match(sql, /drop column if exists force_urgent/);
});

// ── seeds (migrations 2 and 3) against the v3 drafts kept in drafts/ ──
const DRAFTS = join(TESTS, "drafts");
const draft = (n) => readFileSync(join(DRAFTS, n), "utf8");
const mig = (part) => {
  const f = owned(MIG).find((n) => n.includes(part));
  assert.ok(f, part + " migration exists");
  return readFileSync(join(MIG, f), "utf8");
};

test("force_urgent migration also adds the bucket column with its three values (contract section 3)", () => {
  const sql = mig("force_urgent");
  assert.match(sql, /add column if not exists bucket text check \(bucket in \('health_safety', 'licensing_compliance', 'other'\)\)/);
  assert.match(readFileSync(join(ROLL, owned(ROLL).find((n) => n.includes("force_urgent"))), "utf8"), /drop column if exists bucket/);
});

test("walkthrough seed = the S2a v3 draft, byte for byte, followed by S2c part 1 (P39)", () => {
  const a = draft("S2a_walkthrough_items_seed_DRAFT_v3.sql");
  const c = draft("S2c_optional_yard_item_DRAFT_v3.sql");
  const part1 = c.slice(c.indexOf("-- PART 1"), c.indexOf("-- PART 2")).replace(/\n+$/, "\n");
  assert.equal(mig("walkthrough_item_seed"), a + "\n" + part1);
});

test("scorecard seed = the S2b v3 draft, byte for byte, followed by S2c part 2 (FAC-1 -> P39)", () => {
  const b = draft("S2b_scorecard_items_seed_DRAFT_v3.sql");
  const c = draft("S2c_optional_yard_item_DRAFT_v3.sql");
  assert.equal(mig("scorecard_item_seed"), b + "\n" + c.slice(c.indexOf("-- PART 2")));
});

test("seed row counts in the files: 63 + P39 walkthrough rows, 21 scorecard rows, 25 + 1 source rows", () => {
  const w = mig("walkthrough_item_seed");
  assert.equal((w.match(/^  \('[PFCR]\d\d', /gm) || []).length, 64);
  assert.match(w, /on conflict \(code\) do nothing/);
  const s = mig("scorecard_item_seed");
  assert.equal((s.match(/^  \('(RES|FAC|STF)-\d', '(resident|facility|staff)', /gm) || []).length, 21);
  assert.equal((s.match(/^  \('(RES|FAC|STF)-\d', '[PFCR]\d\d'\)/gm) || []).length, 25);
  assert.equal((s.match(/\('FAC-1', 'P39'\)/g) || []).length, 1);
  assert.match(s, /on conflict \(code\) do nothing/);
});

test("seeds touch no schema and no other table", () => {
  for (const part of ["walkthrough_item_seed", "scorecard_item_seed"]) {
    const sql = mig(part).replace(/^--.*$/gm, "").replace(/'(?:[^']|'')*'/g, "''");
    assert.doesNotMatch(sql, /\b(create|alter|drop|truncate|grant|revoke|update|delete)\b/i, part);
  }
});

test("seed rollbacks name only the seeded codes", () => {
  const w = readFileSync(join(ROLL, owned(ROLL).find((n) => n.includes("walkthrough_item_seed"))), "utf8");
  const s = readFileSync(join(ROLL, owned(ROLL).find((n) => n.includes("scorecard_item_seed"))), "utf8");
  assert.match(w, /delete from public\.walkthrough_item where code ~/);
  assert.match(s, /delete from public\.scorecard_item_source/);
  assert.match(s, /delete from public\.scorecard_item where code ~ '\^\(RES\|FAC\|STF\)-\[0-9\]\+\$'/);
});
