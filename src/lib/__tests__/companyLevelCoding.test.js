import { describe, it, expect, vi, beforeEach } from "vitest";

// Capture every write the coders make (no network).
const writes = { alloc: [], rpc: [], census: 0 };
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
vi.mock("@/lib/censusSplit", () => ({
  splitTransactionByCensus: vi.fn(async () => { writes.census += 1; return {}; }),
}));
vi.mock("@/lib/checkClearingMatch", () => ({ clearCheck: vi.fn(async () => ({})) }));

import {
  classifyPendingRow,
  codeTransactionFromVendorRule,
  codeTransactionFromCheckRegister,
  buildCheckRegisterIndex,
} from "@/lib/expenseCodingGroups";
import { buildCompanyLevelChecker, COMPANY_LEVEL_VALUE, facilityIdFromPick } from "@/lib/companyLevelCoding";

const SENIOR_CARE = { id: "e13", llc_id: "LLC-0013", name: "Sacramento Senior Care LLC", status: "active", company_level_coding_only: true };
const PLACEMENT = { id: "e14", llc_id: "LLC-0014", name: "Sacramento Senior Placement LLC", status: "active", company_level_coding_only: false };
const DORMANT = { id: "e16", llc_id: "LLC-0016", name: "Dormant LLC", status: "inactive", company_level_coding_only: false }; // zero homes but inactive
const MULTI = { id: "e01", llc_id: "LLC-0001", name: "Normal Homes LLC", status: "active", company_level_coding_only: false };
const llcs = [SENIOR_CARE, PLACEMENT, MULTI, DORMANT];
const facilities = [
  { id: "bl1", llc_id: "LLC-0013", name: "7117 Main LLC" },
  { id: "bl2", llc_id: "LLC-0013", name: "7121 Main LLC" },
  { id: "h1", llc_id: "LLC-0001", name: "Home 1" },
  { id: "h2", llc_id: "LLC-0001", name: "Home 2" },
];
const checker = buildCompanyLevelChecker(llcs, facilities);
const llcKeyForRow = (t) => t.llc_id;

const comcastRule = { id: "r1", active: true, match_type: "contains", match_pattern: "Xfinity", category_id: "cat200", vendor_id: null, facility_id: null, split_by_census: false };
const rows = {
  comcast: { id: "d46cec8b", llc_id: "LLC-0013", amount: 178.05, description: "ORIG CO NAME:COMCAST-XFINITY", reconciled: false },
  placementCensus: { id: "p1", llc_id: "LLC-0014", amount: 40, description: "QBooks Onl sub", reconciled: false },
  multiHome: { id: "m1", llc_id: "LLC-0001", amount: 50, description: "XFINITY bill", reconciled: false },
};
const ctx = (extra = {}) => ({ vendors: [], staff: [], facilities, llcKeyForRow, categories: [], isCompanyLevel: checker.isCompanyLevel, ...extra });
const classify = (t, vendorRules, extra = {}) =>
  classifyPendingRow(t, { vendorRules, checkRegisterIndex: buildCheckRegisterIndex([]), llcKeyForRow, facilities, isCompanyLevel: checker.isCompanyLevel, ...extra });

beforeEach(() => { writes.alloc = []; writes.rpc = []; writes.census = 0; });

describe("buildCompanyLevelChecker", () => {
  it("flagged company and zero-home company are company-level; a multi-home company is not", () => {
    expect(checker.isCompanyLevel("LLC-0013")).toBe(true);
    expect(checker.isCompanyLevel("LLC-0014")).toBe(true); // zero homes
    expect(checker.isCompanyLevel("LLC-0001")).toBe(false);
    expect(checker.isCompanyLevel("e14")).toBe(true); // entity id form
    expect(checker.isCompanyLevel(null)).toBe(false);
    expect(checker.isCompanyLevel("LLC-9999")).toBe(false); // unknown company
  });
  it("an INACTIVE company with zero homes is NOT company-level (unless flagged)", () => {
    expect(checker.isCompanyLevel("LLC-0016")).toBe(false);
    const flaggedDormant = buildCompanyLevelChecker([{ ...DORMANT, company_level_coding_only: true }], facilities);
    expect(flaggedDormant.isCompanyLevel("LLC-0016")).toBe(true);
  });
  it("only the flagged company is 'flagged' (keeps the dropdown); zero-home has no dropdown", () => {
    expect(checker.isFlagged("LLC-0013")).toBe(true);
    expect(checker.isFlagged("LLC-0014")).toBe(false);
  });
  it("facilities not loaded yet never flips a normal company to company-level", () => {
    const early = buildCompanyLevelChecker(llcs, []);
    expect(early.isCompanyLevel("LLC-0001")).toBe(false);
    expect(early.isCompanyLevel("LLC-0013")).toBe(true); // explicit flag still applies
  });
  it("label is the company name without LLC; sentinel maps to a blank home", () => {
    expect(checker.label("LLC-0013")).toBe("Sacramento Senior Care");
    expect(facilityIdFromPick(COMPANY_LEVEL_VALUE)).toBeNull();
    expect(facilityIdFromPick("")).toBeNull();
    expect(facilityIdFromPick("bl1")).toBe("bl1");
  });
});

describe("classifyPendingRow", () => {
  it("Comcast row in the flagged 18-home company lands in A1 (ready) with no home", () => {
    const c = classify(rows.comcast, [comcastRule]);
    expect(c.section).toBe("A1");
    expect(c.facilityId).toBeNull();
    expect(c.splitByCensus).toBe(false);
  });
  it("zero-home company row matching a census-split rule is A1 company-level, NOT a census split", () => {
    const rule = { ...comcastRule, match_pattern: "QBooks Onl", split_by_census: true };
    const c = classify(rows.placementCensus, [rule]);
    expect(c.section).toBe("A1");
    expect(c.splitByCensus).toBe(false);
  });
  it("a rule's fixed home is ignored for a company-level company", () => {
    const c = classify(rows.comcast, [{ ...comcastRule, facility_id: "someone-elses-home" }]);
    expect(c.section).toBe("A1");
    expect(c.facilityId).toBeNull();
  });
  it("normal multi-home company still lands in A2 (needs a home), exactly as before", () => {
    expect(classify(rows.multiHome, [comcastRule]).section).toBe("A2");
    // and without the company-level predicate at all (old call shape) it is unchanged
    const old = classifyPendingRow(rows.multiHome, { vendorRules: [comcastRule], checkRegisterIndex: buildCheckRegisterIndex([]), llcKeyForRow, facilities });
    expect(old.section).toBe("A2");
    const oldFlagged = classifyPendingRow(rows.comcast, { vendorRules: [comcastRule], checkRegisterIndex: buildCheckRegisterIndex([]), llcKeyForRow, facilities });
    expect(oldFlagged.section).toBe("A2"); // without the flag info the old behavior remains
  });
  it("check payee row in a company-level company is B1 (ready); in a multi-home company it is B2", () => {
    // The check carries no home on its line, like most real checks.
    const reg = (llc) => buildCheckRegisterIndex([{ id: "c1", llc_id: llc, check_number: "1001", status: "outstanding", category_id: "cat200", allocations: [{ expense_category_id: "cat200", amount: 10 }] }]);
    const t13 = { ...rows.comcast, check_number: "1001", description: "CHECK 1001" };
    const t01 = { ...rows.multiHome, check_number: "1001", description: "CHECK 1001" };
    expect(classify(t13, [], { checkRegisterIndex: reg("LLC-0013") }).section).toBe("B1");
    expect(classify(t01, [], { checkRegisterIndex: reg("LLC-0001") }).section).toBe("B2");
  });
});

describe("Accept all coders", () => {
  it("vendor-rule coding of a company-level row writes ONE allocation with a blank home and category 200", async () => {
    const out = await codeTransactionFromVendorRule(rows.comcast, comcastRule, ctx(), "bl1" /* a picked home is ignored */);
    expect(out).toEqual({ coded: true });
    expect(writes.alloc).toHaveLength(1);
    expect(writes.alloc[0]).toMatchObject({ facility_id: null, expense_category_id: "cat200", amount: 178.05 });
    expect(writes.census).toBe(0);
    expect(writes.rpc[0][0]).toBe("validateAndCodeTransaction");
  });
  it("a census-split rule on a company-level company never calls the census split", async () => {
    const rule = { ...comcastRule, match_pattern: "QBooks Onl", split_by_census: true };
    const out = await codeTransactionFromVendorRule(rows.placementCensus, rule, ctx());
    expect(out).toEqual({ coded: true });
    expect(writes.census).toBe(0);
    expect(writes.alloc[0].facility_id).toBeNull();
  });
  it("a rule's fixed home is never written for a company-level company", async () => {
    await codeTransactionFromVendorRule(rows.comcast, { ...comcastRule, facility_id: "bl2" }, ctx());
    expect(writes.alloc[0].facility_id).toBeNull();
  });
  it("normal multi-home company still refuses to code without a home (no blank write)", async () => {
    const out = await codeTransactionFromVendorRule(rows.multiHome, comcastRule, ctx());
    expect(out.reason).toMatch(/needs manual facility/);
    expect(writes.alloc).toHaveLength(0);
    const withHome = await codeTransactionFromVendorRule(rows.multiHome, comcastRule, ctx(), "h1");
    expect(withHome).toEqual({ coded: true });
    expect(writes.alloc[0].facility_id).toBe("h1");
  });
  it("normal multi-home company still splits by census for a census rule", async () => {
    const rule = { ...comcastRule, split_by_census: true };
    const out = await codeTransactionFromVendorRule(rows.multiHome, rule, ctx());
    expect(out).toEqual({ coded: true });
    expect(writes.census).toBe(1);
  });
  it("check-register coding of a company-level row writes blank homes even if the check names a home", async () => {
    const check = { id: "c1", llc_id: "LLC-0013", check_number: "1001", category_id: "cat200", allocations: [{ facility_id: "bl1", expense_category_id: "cat200", amount: 178.05 }] };
    const t = { ...rows.comcast, check_number: "1001" };
    const out = await codeTransactionFromCheckRegister(t, check, { facilities, llcKeyForRow, vendorById: {}, isCompanyLevel: checker.isCompanyLevel });
    expect(out).toEqual({ coded: true });
    expect(writes.alloc).toHaveLength(1);
    expect(writes.alloc[0].facility_id).toBeNull();
  });
  it("check-register coding for a multi-home company without a home is still refused", async () => {
    const check = { id: "c2", llc_id: "LLC-0001", check_number: "2002", category_id: "cat200", allocations: [] };
    const t = { ...rows.multiHome, check_number: "2002" };
    const out = await codeTransactionFromCheckRegister(t, check, { facilities, llcKeyForRow, vendorById: {}, isCompanyLevel: checker.isCompanyLevel });
    expect(out.reason).toMatch(/needs manual facility/);
    expect(writes.alloc).toHaveLength(0);
  });
});
