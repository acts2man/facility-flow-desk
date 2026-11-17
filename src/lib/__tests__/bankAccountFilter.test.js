import { describe, it, expect } from "vitest";
import {
  ALL_ACCOUNTS,
  bankAccountLabel,
  activeAccountsForLlc,
  shouldShowBankAccountFilter,
  countRowsByAccount,
  applyBankAccountFilter,
} from "@/lib/bankAccountFilter";

const LLC = "Sacramento Senior Care LLC";
const a3809 = { id: "a1", llc_id: "LLC-0013", bank_name: "Chase", last_four: "3809", account_name: "Sacramento Senior Care LLC", active: true };
const a1053 = { id: "a2", llc_id: "LLC-0013", bank_name: "Chase", last_four: "1053", account_name: "Sacramento Senior Care LLC - Bed Lease ", active: true };
const old = { id: "a3", llc_id: "LLC-0013", bank_name: "Chase", last_four: "0001", account_name: "Closed", active: false };
const other = { id: "a4", llc_id: "LLC-0014", bank_name: "Chase", last_four: "2327", account_name: "Sacramento Senior Placement LLC ", active: true };
const accounts = [a3809, a1053, old, other];

describe("bankAccountLabel", () => {
  it("matches the two examples exactly", () => {
    expect(bankAccountLabel(a3809, LLC)).toBe("Chase 3809 - Sacramento Senior Care LLC");
    expect(bankAccountLabel(a1053, LLC)).toBe("Chase 1053 - Bed Lease");
  });
  it("copes with missing parts", () => {
    expect(bankAccountLabel({ bank_name: "Chase", last_four: "1" }, LLC)).toBe("Chase 1");
    expect(bankAccountLabel({ account_name: "Operating" }, LLC)).toBe("Operating");
    expect(bankAccountLabel(null, LLC)).toBe("Bank account");
  });
});

describe("dropdown visibility", () => {
  it("lists only the selected company's ACTIVE accounts, sorted by last four", () => {
    const list = activeAccountsForLlc(accounts, ["LLC-0013", "entity-id-13"]);
    expect(list.map((a) => a.last_four)).toEqual(["1053", "3809"]);
  });
  it("shows only when there is more than one active account", () => {
    expect(shouldShowBankAccountFilter(activeAccountsForLlc(accounts, ["LLC-0013"]))).toBe(true);
    expect(shouldShowBankAccountFilter(activeAccountsForLlc(accounts, ["LLC-0014"]))).toBe(false); // one account
    expect(shouldShowBankAccountFilter(activeAccountsForLlc(accounts, []))).toBe(false); // All LLCs
    expect(shouldShowBankAccountFilter(activeAccountsForLlc([a3809, old], ["LLC-0013"]))).toBe(false); // one active + one inactive
  });
});

describe("filtering", () => {
  const rows = [
    { id: "r1", bank_account_id: "a1" }, { id: "r2", bank_account_id: "a1" },
    { id: "r3", bank_account_id: "a2" }, { id: "r4", bank_account_id: null },
  ];
  const offered = activeAccountsForLlc(accounts, ["LLC-0013"]);
  it("counts rows per account", () => {
    const c = countRowsByAccount(rows);
    expect(c.get("a1")).toBe(2);
    expect(c.get("a2")).toBe(1);
  });
  it("All accounts keeps every row; an account keeps only its rows", () => {
    expect(applyBankAccountFilter(rows, ALL_ACCOUNTS, offered)).toHaveLength(4);
    expect(applyBankAccountFilter(rows, "a2", offered).map((r) => r.id)).toEqual(["r3"]);
    expect(applyBankAccountFilter(rows, "a1", offered).map((r) => r.id)).toEqual(["r1", "r2"]);
  });
  it("a stale pick never hides rows: ignored when the dropdown is not offered or the account is not in it", () => {
    expect(applyBankAccountFilter(rows, "a2", [a3809])).toHaveLength(4); // single-account company
    expect(applyBankAccountFilter(rows, "a2", [])).toHaveLength(4); // All LLCs
    expect(applyBankAccountFilter(rows, "a4", offered)).toHaveLength(4); // account of another company
  });
});
