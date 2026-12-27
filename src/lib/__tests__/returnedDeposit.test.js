import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: vi.fn() } }));
import { looksLikeReturnedItem, defaultPaymentPick, RETURNED_ITEM_CATEGORY_CODE } from "@/lib/returnedDeposit";
import { RETURN_REASONS } from "@/lib/returnedPayment";

const MIG = readFileSync(path.resolve(__dirname, "../../../supabase/migrations/20261227083700_bank_returned_item.sql"), "utf8");

describe("looksLikeReturnedItem", () => {
  const debit = (description) => ({ direction: "debit", amount: -100, description });
  it("matches the bank wordings seen on live", () => {
    expect(looksLikeReturnedItem(debit("DEPOSITED ITEM RETN UNPAID"))).toBe(true);
    expect(looksLikeReturnedItem(debit("DEPOSITED ITEM RETURNED 0123"))).toBe(true);
    expect(looksLikeReturnedItem(debit("RETURNED ITEM CHARGEBACK"))).toBe(true);
    expect(looksLikeReturnedItem(debit("NSF RETURN"))).toBe(true);
  });
  it("ignores deposits and ordinary debits", () => {
    expect(looksLikeReturnedItem({ direction: "credit", amount: 100, description: "DEPOSITED ITEM RETURNED" })).toBe(false);
    expect(looksLikeReturnedItem(debit("FRANCHISE TAX RETURN PAYMENT"))).toBe(false);
    expect(looksLikeReturnedItem(debit("Online Transfer to CHK ...2327"))).toBe(false);
    expect(looksLikeReturnedItem(null)).toBe(false);
  });
});

describe("defaultPaymentPick", () => {
  const c = (payments) => ({ payments });
  it("ticks the one payment of the returned amount", () => {
    expect(defaultPaymentPick(c([{ payment_id: "a", amount: 500 }, { payment_id: "b", amount: 300 }]), 300)).toEqual(["b"]);
  });
  it("ticks every open payment when they add up to the return", () => {
    expect(defaultPaymentPick(c([{ payment_id: "a", amount: 500 }, { payment_id: "b", amount: 300 }]), 800)).toEqual(["a", "b"]);
  });
  it("ticks nothing when it cannot tell", () => {
    expect(defaultPaymentPick(c([{ payment_id: "a", amount: 500 }, { payment_id: "b", amount: 300 }]), 250)).toEqual([]);
  });
  it("links a payment already recorded as returned, and never ticks a plain voided one", () => {
    expect(defaultPaymentPick(c([{ payment_id: "a", amount: 400, voided: true, already_returned: true }]), 400)).toEqual(["a"]);
    expect(defaultPaymentPick(c([{ payment_id: "a", amount: 400, voided: true }]), 400)).toEqual([]);
  });
});

describe("migration contract", () => {
  it("creates category 985 as non_expense", () => {
    expect(RETURNED_ITEM_CATEGORY_CODE).toBe("985");
    expect(MIG).toMatch(/select '985', 'Returned Deposit Items'/);
    expect(MIG).toMatch(/true, 'non_expense', 'exclude'/);
  });
  it("reason codes match the dialog list", () => {
    const sqlReasons = MIG.match(/reason_code in \(([^)]*)\)/)[1].match(/'([a-z_]+)'/g).map((s) => s.replace(/'/g, ""));
    expect(sqlReasons).toEqual(RETURN_REASONS.map((r) => r.value));
  });
  it("reuses record_returned_payment, is a dry run by default and is gated", () => {
    expect(MIG).toMatch(/public\.record_returned_payment\(v_root/);
    expect(MIG).toMatch(/p_dry_run boolean default true\)/);
    expect(MIG).toMatch(/money_rpc_caller_ok\('money'\)/);
    expect(MIG).toMatch(/revoke all on function public\.bank_record_returned_item\([^)]*\)\s+from public, anon/);
    expect(MIG).toMatch(/constraint bank_returned_item_return_once unique \(return_txn_id\)/);
  });
  it("never sends email itself", () => {
    expect(MIG).not.toMatch(/net\.http_post/);
  });
});
