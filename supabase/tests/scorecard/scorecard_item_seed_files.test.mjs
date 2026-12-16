// File checks for the scorecard seed (20261203182100). Plain node: node --test supabase/tests/scorecard/
// Moved here from supabase/tests/overseer_seed/s2_files.test.mjs when the seed moved from #1376 to the scorecard core PR.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const find = (dir, part) => {
  const f = readdirSync(join(root, "supabase", dir)).filter((n) => n.includes(part));
  assert.equal(f.length, 1, "exactly one *" + part + " in " + dir);
  return readFileSync(join(root, "supabase", dir, f[0]), "utf8");
};
const core = readdirSync(join(root, "supabase", "migrations")).find((n) => n.endsWith("_scorecard_core.sql"));
const seedName = readdirSync(join(root, "supabase", "migrations")).find((n) => n.endsWith("_scorecard_item_seed.sql"));

test("the seed sorts after the scorecard core (it inserts into the core's tables)", () => {
  assert.ok(core && seedName);
  assert.ok(seedName > core, seedName + " must sort after " + core);
});

test("scorecard seed row counts: 21 items, 25 + 1 source rows, FAC-1 -> P39 once", () => {
  const s = find("migrations", "_scorecard_item_seed.sql");
  assert.equal((s.match(/^  \('(RES|FAC|STF)-\d', '(resident|facility|staff)', /gm) || []).length, 21);
  assert.equal((s.match(/^  \('(RES|FAC|STF)-\d', '[PFCR]\d\d'\)/gm) || []).length, 25);
  assert.equal((s.match(/\('FAC-1', 'P39'\)/g) || []).length, 1);
  assert.match(s, /on conflict \(code\) do nothing/);
});

test("scorecard seed touches no schema and no other table", () => {
  const sql = find("migrations", "_scorecard_item_seed.sql").replace(/^--.*$/gm, "").replace(/'(?:[^']|'')*'/g, "''");
  assert.doesNotMatch(sql, /\b(create|alter|drop|truncate|grant|revoke|update|delete)\b/i);
});

test("scorecard seed rollback names only the seeded codes", () => {
  const s = find("rollbacks", "_rollback_scorecard_item_seed.sql");
  assert.match(s, /delete from public\.scorecard_item_source/);
  assert.match(s, /delete from public\.scorecard_item where code ~ '\^\(RES\|FAC\|STF\)-\[0-9\]\+\$'/);
});
