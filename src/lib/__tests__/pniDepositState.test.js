import { describe, it, expect } from "vitest";
import { isOnlinePniSettlement, pniDepositBankState } from "@/lib/pniDepositState";

const deposit = (over = {}) => ({
  txn_type: "deposit",
  amount: 100,
  cash_not_deposited: false,
  bank_transaction_id: null,
  reference_number: null,
  created_by_email: "ninaj1984@gmail.com",
  voided_at: null,
  ...over,
});

// The two live rows this was written for, both on Jordan Northcote's ledger. They
// rendered identically before the fix — the whole point of the bug.
const ONLINE_SEP_3 = deposit({
  amount: 200,
  description: "Online payment",
  reference_number: "pi_3UBgHEAcLdKzhphv1SxIXd6Y",
  payment_method: "card",
  created_by_email: "system",
});
const CASH_MAY_15 = deposit({
  amount: 100,
  description: "PNI reimbursement",
  payment_method: "cash",
});

describe("isOnlinePniSettlement", () => {
  it("matches on either Stripe fingerprint alone", () => {
    expect(isOnlinePniSettlement(deposit({ created_by_email: "system" }))).toBe(true);
    expect(isOnlinePniSettlement(deposit({ reference_number: "pi_abc123" }))).toBe(true);
  });

  it("does not match hand-entered rows", () => {
    expect(isOnlinePniSettlement(CASH_MAY_15)).toBe(false);
    expect(isOnlinePniSettlement(deposit({ reference_number: "1042" }))).toBe(false);
    // A check whose number happens to lead with the letters, not the pi_ prefix.
    expect(isOnlinePniSettlement(deposit({ reference_number: "pinnacle-4471" }))).toBe(false);
    expect(isOnlinePniSettlement(null)).toBe(false);
  });

  it("ignores payment_method — a hand-entered ACH really is awaiting the bank", () => {
    const manualAch = deposit({ payment_method: "ach" });
    expect(isOnlinePniSettlement(manualAch)).toBe(false);
    expect(pniDepositBankState(manualAch)).toBe("pending");
  });
});

describe("pniDepositBankState", () => {
  it("clears the online payment of being undeposited cash", () => {
    expect(pniDepositBankState(ONLINE_SEP_3)).toBe("electronic");
  });

  it("keeps genuinely un-banked cash flagged as pending", () => {
    expect(pniDepositBankState(CASH_MAY_15)).toBe("pending");
  });

  it("calls cash that was cashed and kept its own thing, not 'not YET'", () => {
    expect(pniDepositBankState(deposit({ cash_not_deposited: true }))).toBe("cash_kept");
  });

  it("prefers the reconciled bank date over the electronic label once matched", () => {
    expect(pniDepositBankState(deposit({ bank_transaction_id: "bt1" }))).toBe("reconciled");
    expect(
      pniDepositBankState({ ...ONLINE_SEP_3, bank_transaction_id: "bt1" }),
    ).toBe("reconciled");
  });

  it("ranks cash_not_deposited above every other state", () => {
    expect(
      pniDepositBankState(deposit({ cash_not_deposited: true, bank_transaction_id: "bt1" })),
    ).toBe("cash_kept");
  });

  it("says nothing for purchases and voided rows", () => {
    expect(pniDepositBankState(deposit({ txn_type: "purchase" }))).toBe("none");
    expect(pniDepositBankState({ ...ONLINE_SEP_3, voided_at: "2026-09-04" })).toBe("none");
    expect(pniDepositBankState(deposit({ voided_at: "2026-09-04" }))).toBe("none");
    expect(pniDepositBankState(null)).toBe("none");
  });
});
