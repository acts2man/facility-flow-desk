// Pins 20261126015400_definer_revoke_batch1_signed_out.sql. The behaviour was proven against production in a
// rolled-back transaction (supabase/tests/definer_revoke_batch1/01_rollback_test.sql, PR body); this keeps the
// three lists, the revokes, the rollback and the proof from drifting apart or being edited away.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const VER = "20261126015400";
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const migration = read(`supabase/migrations/${VER}_definer_revoke_batch1_signed_out.sql`);
const rollback = read(`supabase/rollbacks/${VER}_rollback_definer_revoke_batch1_signed_out.sql`);
const proof = read("supabase/tests/definer_revoke_batch1/01_rollback_test.sql");

const sigs = (text) => [...text.matchAll(/'(public\.[a-z_0-9]+\([^']*\))'/g)].map((m) => m[1]);
const arrayOf = (text, name) => {
  const m = text.match(new RegExp(`${name}\\s+text\\[\\]\\s*:=\\s*array\\[([\\s\\S]*?)\\];`));
  expect(m, `array ${name}`).toBeTruthy();
  return sigs(m[1]);
};

describe("definer revoke batch 1", () => {
  const a = arrayOf(migration, "v_a");
  const b = arrayOf(migration, "v_b");
  const c = arrayOf(migration, "v_c");

  it("has 14 + 2 + 14 = 30 distinct signatures", () => {
    expect(a).toHaveLength(14);
    expect(b).toHaveLength(2);
    expect(c).toHaveLength(14);
    expect(new Set([...a, ...b, ...c]).size).toBe(30);
  });

  it("names the exact functions the owner approved", () => {
    expect(b.sort()).toEqual(
      ["public.sweep_abandoned_invoice_drafts(integer)", "public.verify_insurance_address(uuid,text)"].sort(),
    );
    const names = [...a, ...b, ...c].map((s) => s.replace(/^public\./, "").replace(/\(.*$/, ""));
    for (const n of [
      "edit_payment_amount", "apply_vendor_rules", "reconcile_deposit_to_payment", "bulk_delete_threads_permanent",
      "bulk_set_thread_deleted", "bulk_set_thread_junk", "complete_income_step", "start_income_pathway",
      "sync_resident_billing_flags", "save_insurance_mailing_address", "fire_pcp_alert", "claim_invoice_number",
      "ensure_mc_lt_billing_on_wrap", "notify_collections_worklist", "notify_delivery_queues",
      "check_wrapped_unbilled_mc_lt", "escalate_stale_unavailability", "generate_transportation_payment_tasks",
      "prune_timesheet_link_runs", "run_late_fees", "promote_alerts_to_tasks", "carry_forward_collections_worklist",
      "generate_insurance_verification_tasks", "raise_link_dispatch_alert", "recompute_has_matched_payments",
      "sync_ach_setup_rollup_task", "resolve_alert_tasks",
    ]) expect(names).toContain(n);
  });

  it("leaves out everything the owner said to leave alone", () => {
    for (const n of [
      "record_email_delivery_event", "run_collections_automation", "has_finance_access", "can_run_payout", "is_exec",
      "is_exec_or_home_director", "_has_functional_role", "can_see_task", "kb_category_visible", "ai_dev_worker", "ai_dev_session",
    ]) {
      expect(migration.replace(/^--.*$/gm, "")).not.toMatch(new RegExp(n));
    }
  });

  it("revokes PUBLIC and anon from group A and keeps authenticated + service_role", () => {
    expect(migration).toMatch(/revoke all on function %s from public, anon'/);
    expect(migration).toMatch(/grant execute on function %s to authenticated, service_role'/);
  });

  it("also revokes authenticated from groups B and C and keeps only service_role", () => {
    expect(migration).toMatch(/revoke all on function %s from public, anon, authenticated'/);
    expect(migration).toMatch(/grant execute on function %s to service_role'/);
  });

  it("changes no function body, table or policy", () => {
    const code = migration.replace(/^--.*$/gm, "");
    expect(code).not.toMatch(/create\s+(or\s+replace\s+)?function/i);
    expect(code).not.toMatch(/\b(alter\s+table|create\s+table|create\s+policy|drop\s+|insert\s+into|update\s+\w+\s+set|delete\s+from)\b/i);
  });

  it("the rollback covers the same 30 and re-grants anon, authenticated, service_role", () => {
    const r = arrayOf(rollback, "v_all");
    expect(r.sort()).toEqual([...a, ...b, ...c].sort());
    expect(rollback).toMatch(/to anon, authenticated, service_role/);
  });

  it("the proof lists the same 30 and keeps its count checks", () => {
    expect(arrayOf(proof, "v_a").sort()).toEqual([...a].sort());
    expect(arrayOf(proof, "v_bc").sort()).toEqual([...b, ...c].sort());
    expect(proof).toMatch(/v_pre_anon - v_now_anon = 30/);
    expect(proof).toMatch(/v_pre_auth - v_now_auth = 16/);
    expect(proof).toMatch(/v_n=30/);
    expect(proof).toMatch(/set local role anon/);
    expect(proof).toMatch(/set local role authenticated/);
    expect(proof).toMatch(/set local role service_role/);
    expect(proof.trimEnd().endsWith("end $$;")).toBe(true);
    expect(proof).toMatch(/raise exception E'RESULT/);
  });
});
