import { describe, it, expect } from "vitest";
import {
  isWorkerAdvanceCategory,
  workerAdvanceRowMissingStaff,
  firstWorkerAdvanceLineMissingStaff,
  workerAdvanceStaffError,
  groupCodingCategories,
  staffPickerOptions,
  staffOptionLabel,
  staffOptionLabels,
} from "@/lib/workerAdvances";

// The live category rows this rule is about (codes and names as verified live).
const ADVANCES = { id: "c150", code: 150, name: "Worker Advances (Repayable)", account_type: "non_expense", active: true };
const RENT = { id: "c510", code: 510, name: "Rent / Lease (Fixed)", account_type: "expense", active: true };
const OWNER_DRAW = { id: "c920", code: 920, name: "Owner Draw / Owner Contribution", account_type: "non_expense", active: true };
const UNCAT = { id: "c999", code: "999", name: "Uncategorized", account_type: null, active: true };
const REFUND = { id: "c970", code: 970, name: "Customer Refunds & Allowances", account_type: "income", active: true };
const CATS = [ADVANCES, RENT, OWNER_DRAW, UNCAT, REFUND];

describe("isWorkerAdvanceCategory", () => {
  it("matches 150 by numeric code, including a string code", () => {
    expect(isWorkerAdvanceCategory(ADVANCES)).toBe(true);
    expect(isWorkerAdvanceCategory({ ...ADVANCES, code: "150" })).toBe(true);
  });
  it("falls back to the exact name when the code is missing", () => {
    expect(isWorkerAdvanceCategory({ id: "x", code: null, name: "worker advances (repayable)" })).toBe(true);
  });
  it("does not match other non-expense categories or nothing", () => {
    expect(isWorkerAdvanceCategory(OWNER_DRAW)).toBe(false);
    expect(isWorkerAdvanceCategory(RENT)).toBe(false);
    expect(isWorkerAdvanceCategory(null)).toBe(false);
  });
});

describe("150 requires a staff member", () => {
  it("flags a 150 line with no staff_id", () => {
    expect(workerAdvanceRowMissingStaff(CATS, { expense_category_id: "c150", staff_id: null })).toBe(true);
    expect(workerAdvanceRowMissingStaff(CATS, { expense_category_id: "c150", staff_id: "" })).toBe(true);
  });
  it("passes a 150 line with a staff_id, and any non-150 line without one", () => {
    expect(workerAdvanceRowMissingStaff(CATS, { expense_category_id: "c150", staff_id: "s1" })).toBe(false);
    expect(workerAdvanceRowMissingStaff(CATS, { expense_category_id: "c510", staff_id: null })).toBe(false);
    expect(workerAdvanceRowMissingStaff(CATS, { expense_category_id: "c920", staff_id: null })).toBe(false);
  });
  it("names the FIRST offending line, 1-based, in the save error", () => {
    const allocations = [
      { expense_category_id: "c510", staff_id: null, amount: 100 },
      { expense_category_id: "c150", staff_id: null, amount: 89 },
      { expense_category_id: "c150", staff_id: null, amount: 11 },
    ];
    expect(firstWorkerAdvanceLineMissingStaff(CATS, allocations)).toBe(1);
    expect(workerAdvanceStaffError(CATS, allocations)).toMatch(/^Line 2: 150 Worker Advances \(Repayable\) needs a staff member/);
  });
  it("returns null when every 150 line has a staff member", () => {
    expect(workerAdvanceStaffError(CATS, [
      { expense_category_id: "c150", staff_id: "s1" },
      { expense_category_id: "c510", staff_id: null },
    ])).toBeNull();
    expect(workerAdvanceStaffError(CATS, [])).toBeNull();
  });
});

describe("groupCodingCategories", () => {
  it("separates non-expense categories under their own group", () => {
    const { expense, nonExpense } = groupCodingCategories([ADVANCES, RENT, OWNER_DRAW, UNCAT]);
    expect(expense.map(c => c.id)).toEqual(["c510"]);
    // 150 by its explicit account_type; 920 by account_type; 999 by the 9xx
    // code fallback accountTypeOf() applies when account_type is null.
    expect(nonExpense.map(c => c.id)).toEqual(["c150", "c920", "c999"]);
  });
  it("keeps the caller's order inside each group", () => {
    const { nonExpense } = groupCodingCategories([OWNER_DRAW, ADVANCES]);
    expect(nonExpense.map(c => c.id)).toEqual(["c920", "c150"]);
  });
});

describe("staffPickerOptions", () => {
  const STAFF = [
    { id: "s1", first_name: "Zed", last_name: "Young", status: "active" },
    { id: "s2", first_name: "Ann", last_name: "Baker", status: "active" },
    { id: "s3", first_name: "Old", last_name: "Timer", status: "inactive" },
  ];
  it("lists inactive staff too: active first by last name, then inactive", () => {
    expect(staffPickerOptions(STAFF).map(s => s.id)).toEqual(["s2", "s1", "s3"]);
  });
  it("is unchanged by keepId (nobody is dropped any more)", () => {
    expect(staffPickerOptions(STAFF, { keepId: "s3" }).map(s => s.id)).toEqual(["s2", "s1", "s3"]);
  });
});

describe("staffOptionLabel", () => {
  it('renders "Last, First" so the label reads in sort order', () => {
    expect(staffOptionLabel({ first_name: "Veniana", last_name: "Banuve" })).toBe("Banuve, Veniana");
    expect(staffOptionLabel({ first_name: "Luisa", last_name: "Biu" })).toBe("Biu, Luisa");
  });
  it("never appends a facility or LLC, even when the staff row carries one", () => {
    const label = staffOptionLabel({
      first_name: "Shanice", last_name: "Bryan",
      assigned_facility_id: "f20", llc_id: "LLC-0003",
    });
    expect(label).toBe("Bryan, Shanice");
    expect(label).not.toMatch(/#\d+|LLC/);
  });
  it("derives the surname from full_name the way the sort does", () => {
    expect(staffOptionLabel({ full_name: "Ann Baker" })).toBe("Baker, Ann");
    expect(staffOptionLabel({ full_name: "Colline Malcolm Conteh" })).toBe("Conteh, Colline Malcolm");
    expect(staffOptionLabel({ full_name: "Cher" })).toBe("Cher");
    expect(staffOptionLabel({ last_name: "Solo" })).toBe("Solo");
    expect(staffOptionLabel({})).toBe("Staff");
  });
  it("labels read in the same visible order the picker sorts them", () => {
    const options = staffPickerOptions([
      { id: "s1", first_name: "Shanice", last_name: "Bryan", status: "active" },
      { id: "s2", first_name: "Veniana", last_name: "Banuve", status: "active" },
      { id: "s3", first_name: "Luisa", last_name: "Biu", status: "active" },
    ]);
    expect(options.map(staffOptionLabel)).toEqual(["Banuve, Veniana", "Biu, Luisa", "Bryan, Shanice"]);
  });
});

describe("staffOptionLabels", () => {
  it("leaves unique names bare", () => {
    const labels = staffOptionLabels([
      { id: "s1", first_name: "Ann", last_name: "Baker", role: "caregiver", assigned_facility_id: "f1" },
      { id: "s2", first_name: "Zed", last_name: "Young", role: "caregiver", assigned_facility_id: "f2" },
    ]);
    expect(labels.get("s1")).toBe("Baker, Ann");
    expect(labels.get("s2")).toBe("Young, Zed");
  });
  it("disambiguates identical names with the job title, never the facility", () => {
    const labels = staffOptionLabels([
      { id: "s1", first_name: "Ann", last_name: "Baker", role: "caregiver", assigned_facility_id: "f1" },
      { id: "s2", first_name: "Ann", last_name: "Baker", role: "team_lead", assigned_facility_id: "f2" },
      { id: "s3", first_name: "Ann", last_name: "Baker", assigned_facility_id: "f3" },
    ]);
    expect(labels.get("s1")).toBe("Baker, Ann · Caregiver");
    expect(labels.get("s2")).toBe("Baker, Ann · Team Lead");
    // No role to disambiguate with: stays bare rather than falling back to a home.
    expect(labels.get("s3")).toBe("Baker, Ann");
    for (const v of labels.values()) expect(v).not.toMatch(/#\d+|LLC|f[123]/);
  });
});
