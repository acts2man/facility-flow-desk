import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { heldCashByLlc, refundFormError, REFUND_METHODS } from "../cashRefund";

const sql = fs.readFileSync(
  path.resolve(__dirname, "../../../supabase/migrations/20261214231500_resident_cash_refund.sql"), "utf8");

describe("cash on account refund (TKT-01057)", () => {
  it("totals held cash per company the same way the held-cash readers do", () => {
    const rows = [
      { amount: 100, llc_id: "LLC-0003" },
      { amount: 200, llc_id: "LLC-0003" },
      { amount: 50, llc_id: null },
      { amount: 70, llc_id: "LLC-0003", status: "reversed" },
      { amount: 80, llc_id: "LLC-0003", invoice_id: "x" },
      { amount: 90, llc_id: "LLC-0003", is_soft_deleted: true },
    ];
    expect(heldCashByLlc(rows)).toEqual([{ llc_id: "LLC-0003", amount: 350 }]);
  });
  it("refuses more than is on account before anything is sent", () => {
    const base = { llcId: "LLC-0003", bankAccountId: "b", checkNumber: "1001", method: "live_check", maxAmount: 300 };
    expect(refundFormError({ ...base, amount: "120" })).toBeNull();
    expect(refundFormError({ ...base, amount: "301" })).toMatch(/more than/);
    expect(refundFormError({ ...base, amount: "0" })).toBeTruthy();
    expect(refundFormError({ ...base, amount: "1.234" })).toMatch(/two decimals/);
    expect(refundFormError({ ...base, amount: "10", checkNumber: " " })).toBeTruthy();
  });
  it("offers only the methods the database accepts", () => {
    const allowed = sql.match(/not in \('live_check', 'check', 'ach', 'zelle'\)/);
    expect(allowed).toBeTruthy();
    for (const m of REFUND_METHODS) expect(["live_check", "check", "ach", "zelle"]).toContain(m.value);
  });
  it("is gated on the check-register gate, dry run by default, and never anon-callable", () => {
    expect(sql).toMatch(/if not public\.has_finance_access\(\) then[\s\S]*?errcode = '42501'/);
    expect(sql).toMatch(/p_dry_run\s+boolean default true/);
    expect(sql).toMatch(/revoke all on function public\.refund_cash_on_account\([^)]*\) from public, anon/);
    expect(sql).toMatch(/revoke all on function public\.can_refund_cash_on_account\(\) from public, anon/);
  });
  it("uses the same held-cash pool as the billing engine and does not change the engine", () => {
    expect(sql).toMatch(/coalesce\(p\.status, ''\) <> 'reversed'/);
    expect(sql).toMatch(/order by p\.payment_date asc, p\.created_at asc nulls first, p\.id asc/);
    expect(sql).not.toMatch(/create or replace function public\.apply_held_cash_to_invoice/);
    expect(sql).not.toMatch(/create or replace function public\.generate_/);
  });
  it("writes a refund check with no vendor, so the 1099 flag cannot fire, and restores on void", () => {
    expect(sql).toMatch(/'refund', p_method/);
    expect(sql).toMatch(/v_check_no, p_bank_account_id, p_llc_id, null, v_cat/);
    expect(sql).toMatch(/after update of status on public\.check_register/);
    expect(sql).toMatch(/set status = rp\.prior_status/);
  });
});
