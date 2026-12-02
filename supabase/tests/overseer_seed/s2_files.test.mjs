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
    ...readdirSync(TESTS).map((f) => join(TESTS, f)),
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
