// Fails if any file this stream owns contains a 14-digit stamp in its TEXT (a stamp may appear only in a file NAME).
// Run: node --test supabase/tests/overseer_rules/no_stamps.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const owned = [
  ...fs.readdirSync(path.join(root, "supabase/migrations")).filter((f) => f.endsWith("_overseer_rules.sql")).map((f) => `supabase/migrations/${f}`),
  ...fs.readdirSync(path.join(root, "supabase/rollbacks")).filter((f) => f.endsWith("_rollback_overseer_rules.sql")).map((f) => `supabase/rollbacks/${f}`),
  ...fs.readdirSync(path.join(root, "supabase/tests/overseer_rules")).map((f) => `supabase/tests/overseer_rules/${f}`),
];

test("this stream owns its migration, rollback and tests", () => {
  assert.ok(owned.some((f) => f.startsWith("supabase/migrations/")), "migration file missing");
  assert.ok(owned.some((f) => f.startsWith("supabase/rollbacks/")), "rollback file missing");
});

for (const f of owned) {
  test(`no 14-digit stamp inside ${f}`, () => {
    const hits = fs.readFileSync(path.join(root, f), "utf8").match(/(?<!\d)\d{14}(?!\d)/g);
    assert.equal(hits, null, `stamp text found in ${f}: ${hits}`);
  });
}

test("migration file name carries a 14-digit stamp, then _overseer_rules.sql", () => {
  const m = owned.find((f) => f.startsWith("supabase/migrations/"));
  assert.match(path.basename(m), /^\d{14}_overseer_rules\.sql$/);
});
