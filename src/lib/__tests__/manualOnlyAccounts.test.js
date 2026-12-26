import { describe, it, expect, vi, beforeEach } from "vitest";

const writes = { alloc: [], rpc: [] };
vi.mock("@/api/base44Client", () => ({
  base44: {
    entities: {
      BankTransaction: { update: vi.fn(async () => ({})) },
      TransactionAllocation: {
        filter: vi.fn(async () => []),
        delete: vi.fn(async () => ({})),
        create: vi.fn(async (row) => { writes.alloc.push(row); return row; }),
      },
    },
    functions: { invoke: vi.fn(async (name, args) => { writes.rpc.push([name, args]); return { data: { success: true } }; }) },
  },
}));
vi.mock("@/lib/censusSplit", () => ({ splitTransactionByCensus: vi.fn(async () => ({})) }));
vi.mock("@/lib/checkClearingMatch", () => ({ clearCheck: vi.fn(async () => ({})) }));

import {
  classifyPendingRow,
  codeTransactionFromVendorRule,
  codeTransactionFromCheckRegister,
  buildCheckRegisterIndex,
} from "@/lib/expenseCodingGroups";
import { buildCompanyLevelChecker } from "@/lib/companyLevelCoding";
import { buildManualOnlyChecker } from "@/lib/manualOnlyAccounts";

const llcs = [
  { id: "e13", llc_id: "LLC-0013", name: "Sacramento Senior Care LLC", status: "active", company_level_coding_only: true },
  { id: "e12", llc_id: "LLC-0012", name: "Vita Bella LLC", status: "active", company_level_coding_only: false },
];
const facilities = [
  { id: "bl1", llc_id: "LLC-0013", name: "7117 Main LLC" },
  { id: "h1", llc_id: "LLC-0012", name: "Home 1" },
  { id: "h2", llc_id: "LLC-0012", name: "Home 2" },
];
const accounts = [
  { id: "a3809", llc_id: "LLC-0013", last_four: "3809", exclude_from_auto_coding: false },
  { id: "a1053", llc_id: "LLC-0013", last_four: "1053", exclude_from_auto_coding: true },
  { id: "a3856", llc_id: "LLC-0012", last_four: "3856", exclude_from_auto_coding: false },
];
const level = buildCompanyLevelChecker(llcs, facilities);
const manual = buildManualOnlyChecker(accounts);
const llcKeyForRow = (t) => t.llc_id;
const rule = { id: "r1", active: true, match_type: "contains", match_pattern: "Xfinity", category_id: "cat200", vendor_id: null, facility_id: null, split_by_census: false };
const row = (acct, llc = "LLC-0013", extra = {}) => ({ id: `t-${acct}`, llc_id: llc, bank_account_id: acct, amount: 178.05, description: "COMCAST-XFINITY cable", reconciled: false, ...extra });
const classify = (t, extra = {}) => classifyPendingRow(t, { vendorRules: [rule], checkRegisterIndex: buildCheckRegisterIndex([]), llcKeyForRow, facilities, isCompanyLevel: level.isCompanyLevel, isManualOnly: manual, ...extra });
const ctx = (extra = {}) => ({ vendors: [], staff: [], facilities, llcKeyForRow, categories: [], isCompanyLevel: level.isCompanyLevel, isManualOnly: manual, ...extra });

beforeEach(() => { writes.alloc = []; writes.rpc = []; });

describe("buildManualOnlyChecker", () => {
  it("flags only rows of a flagged account", () => {
    expect(manual(row("a1053"))).toBe(true);
    expect(manual(row("a3809"))).toBe(false);
    expect(manual(row(null))).toBe(false);
    expect(manual(null)).toBe(false);
  });
  it("tolerates the column not existing yet (migration not applied)", () => {
    const noColumn = buildManualOnlyChecker([{ id: "a1053", llc_id: "LLC-0013", last_four: "1053" }]);
    expect(noColumn(row("a1053"))).toBe(false);
    expect(buildManualOnlyChecker(undefined)(row("a1053"))).toBe(false);
  });
});

describe("classifyPendingRow", () => {
  it("a rule-matched row from the flagged account goes to needs review (C), never ready", () => {
    expect(classify(row("a1053")).section).toBe("C");
    expect(classify(row("a1053")).manualOnly).toBe(true);
  });
  it("the same row from the other LLC-0013 account is unchanged (ready)", () => {
    expect(classify(row("a3809")).section).toBe("A1");
  });
  it("a check-payee row from the flagged account is needs review, not ready", () => {
    const reg = buildCheckRegisterIndex([{ id: "c1", llc_id: "LLC-0013", check_number: "214", status: "outstanding", category_id: "cat320", allocations: [] }]);
    const t = (acct) => ({ ...row(acct), check_number: "214", description: "CHECK 214" });
    expect(classify(t("a1053"), { vendorRules: [], checkRegisterIndex: reg }).section).toBe("C");
    expect(classify(t("a3809"), { vendorRules: [], checkRegisterIndex: reg }).section).toBe("B1");
  });
  it("a normal single-account multi-home company is unchanged (still needs a home)", () => {
    expect(classify(row("a3856", "LLC-0012")).section).toBe("A2");
  });
  it("without the new option the classifier behaves exactly as before", () => {
    const old = classifyPendingRow(row("a1053"), { vendorRules: [rule], checkRegisterIndex: buildCheckRegisterIndex([]), llcKeyForRow, facilities, isCompanyLevel: level.isCompanyLevel });
    expect(old.section).toBe("A1");
  });
});

describe("Accept-all coders refuse flagged rows (second line of defense)", () => {
  it("vendor-rule coder writes nothing for a flagged row", async () => {
    const out = await codeTransactionFromVendorRule(row("a1053"), rule, ctx());
    expect(out.reason).toMatch(/manual-only/);
    expect(writes.alloc).toHaveLength(0);
    expect(writes.rpc).toHaveLength(0);
  });
  it("check-register coder writes nothing for a flagged row", async () => {
    const check = { id: "c1", llc_id: "LLC-0013", check_number: "214", category_id: "cat320", allocations: [] };
    const out = await codeTransactionFromCheckRegister({ ...row("a1053"), check_number: "214" }, check, { facilities, llcKeyForRow, vendorById: {}, isCompanyLevel: level.isCompanyLevel, isManualOnly: manual });
    expect(out.reason).toMatch(/manual-only/);
    expect(writes.alloc).toHaveLength(0);
  });
  it("the unflagged account still codes company-level as before", async () => {
    const out = await codeTransactionFromVendorRule(row("a3809"), rule, ctx());
    expect(out).toEqual({ coded: true });
    expect(writes.alloc[0]).toMatchObject({ facility_id: null, expense_category_id: "cat200" });
  });
});
