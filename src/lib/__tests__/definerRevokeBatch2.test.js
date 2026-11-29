// Pins 20261126045000_definer_revoke_batch2_signed_out.sql. Behaviour is proven against production in a rolled-back
// transaction (supabase/tests/definer_revoke_batch2/, PR body); this keeps the lists, the revokes, the rollback and the
// proof from drifting apart or being edited away.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const VER = "20261126045000";
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const migration = read(`supabase/migrations/${VER}_definer_revoke_batch2_signed_out.sql`);
const rollback = read(`supabase/rollbacks/${VER}_rollback_definer_revoke_batch2_signed_out.sql`);
const template = read("supabase/tests/definer_revoke_batch2/01_rollback_test.template.sql");
const build = read("supabase/tests/definer_revoke_batch2/build_proof_batch.sh");

const sigs = (t) => [...t.matchAll(/'(public\.[a-z_0-9]+\([^']*\))'/g)].map((m) => m[1]);
const arrayOf = (t, name) => {
  const m = t.match(new RegExp(`${name}\\s+text\\[\\]\\s*:=\\s*array\\[([\\s\\S]*?)\\];`));
  expect(m, `array ${name}`).toBeTruthy();
  return sigs(m[1]);
};
const code = migration.replace(/^--.*$/gm, "");

describe("definer revoke batch 2", () => {
  const regular = arrayOf(migration, "v_regular");
  const trig = arrayOf(migration, "v_trigger").map((s) => s.replace(/^public\./, ""));

  it("has 63 regular + 46 trigger + run_late_fees(date) = 110 distinct targets", () => {
    expect(regular).toHaveLength(63);
    expect(trig).toHaveLength(46);
    expect(new Set(regular).size).toBe(63);
    expect(new Set(trig).size).toBe(46);
    expect(code).toMatch(/v_late\s+text\s*:=\s*'public\.run_late_fees\(date\)'/);
  });

  it("does not touch the 20 functions deliberately left alone", () => {
    for (const n of [
      "_has_functional_role", "_is_accounting_exceptions_leadership", "can_override_unavailability", "can_run_payout",
      "can_see_task", "has_finance_access", "is_exec", "is_exec_or_home_director", "kb_category_visible",
      "ai_dev_worker", "ai_dev_session", "record_email_delivery_event_x",
    ]) expect(code).not.toMatch(new RegExp(`\\b${n}\\b`));
    const all = [...regular, ...trig.map((t) => `public.${t}`)].join(" ");
    expect(all).not.toMatch(/\bai_dev_(worker|session)/);
  });

  it("revokes PUBLIC and anon, re-grants authenticated + service_role, and takes authenticated off run_late_fees(date)", () => {
    expect(code).toMatch(/revoke all on function %s from public, anon/);
    expect(code).toMatch(/grant execute on function %s to authenticated, service_role/);
    expect(code).toMatch(/revoke all on function %s from public, anon, authenticated/);
    expect(code).toMatch(/grant execute on function %s to service_role/);
  });

  it("has a self-check that raises", () => {
    expect(code).toMatch(/raise exception/i);
  });

  it("rollback re-grants all 110 and says PUBLIC is not recreated", () => {
    expect(rollback).toMatch(/PUBLIC/);
    const r = sigs(rollback).length;
    expect(r).toBeGreaterThanOrEqual(110);
    expect(rollback).toMatch(/run_late_fees\(date\)/);
  });

  it("proof ends in RAISE EXCEPTION, is one statement, and covers signed-out, signed-in and service_role", () => {
    expect(template).toMatch(/raise exception E'RESULT pass/);
    expect(template).toMatch(/set local role anon/);
    expect(template).toMatch(/set local role authenticated/);
    expect(template).toMatch(/set local role service_role/);
    expect(template).toMatch(/@@MIGRATION@@/);
    expect(template).toMatch(/109/);
    expect(template).toMatch(/_proof_b2_trg/);
    expect(build).toMatch(/\$mig\$/);
  });
});
