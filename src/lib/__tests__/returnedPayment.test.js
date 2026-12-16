import { describe, it, expect, vi } from "vitest";
import fs from "fs";
import path from "path";
vi.mock("@/lib/supabaseClient", () => ({ supabase: {} }));
import { RETURN_REASONS, RETURNED_CHECK_FEE } from "../returnedPayment";
import { classifyPayment, returnedCheckDate } from "../statementDisplay";

const sql = fs.readFileSync(
  path.resolve(__dirname, "../../../supabase/migrations/20261214233000_returned_payment.sql"), "utf8");

describe("payment returned (TKT-01068)", () => {
  it("offers exactly the reasons the database accepts", () => {
    const m = sql.match(/reason_code in \(([^)]*)\)/);
    const allowed = m[1].split(",").map((x) => x.trim().replace(/'/g, ""));
    expect(RETURN_REASONS.map((r) => r.value).sort()).toEqual(allowed.sort());
  });
  it("shows the same fee the database charges", () => {
    expect(sql).toMatch(new RegExp(`select ${RETURNED_CHECK_FEE}\\.00::numeric`));
  });
  it("writes a void marker the statements show as a returned check, dated the return date, for every reason", () => {
    for (const label of ["NSF / insufficient funds", "payer stopped payment", "account closed", "chargeback"]) {
      const notes = `Check 1234\n[VOIDED 2026-12-14T23:06:56Z by a@b: returned unpaid 12/10/2026 (${label}) - bank letter]`;
      const pmt = { notes, is_soft_deleted: true, reference_number: "1234" };
      expect(classifyPayment(pmt).returned).toBe(true);
      expect(returnedCheckDate(pmt)).toBe("2026-12-10");
    }
    expect(sql).toMatch(/format\('returned unpaid %s \(%s\)%s', to_char\(p_return_date, 'MM\/DD\/YYYY'\)/);
    expect(sql).toMatch(/format\('\[VOIDED %s by %s: %s\]'/);
  });
  it("never charges the late fee, is gated, dry run by default, idempotent per check", () => {
    expect(sql).not.toMatch(/late_fee_applied\s*=\s*true/);
    expect(sql).toMatch(/if not public\.can_use_billing_money_tables\(\) then[\s\S]*?errcode = '42501'/);
    expect(sql).toMatch(/p_dry_run\s+boolean default true/);
    expect(sql).toMatch(/payment_id\s+uuid not null unique/);
    expect(sql).toMatch(/revoke all on function public\.record_returned_payment\([^)]*\) from public, anon/);
  });
  it("recomputes balances from their parts and reverses cascaded rows too", () => {
    expect(sql).toMatch(/coalesce\(v_inv\.total, 0\) - v_paid - coalesce\(v_inv\.credits_applied, 0\)/);
    expect(sql).toMatch(/p\.id = v_root or p\.cascaded_from_payment_id = v_root/);
    expect(sql).not.toMatch(/create or replace function public\.run_late_fees/);
  });
});
