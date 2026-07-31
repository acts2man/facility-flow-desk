import { describe, it, expect } from "vitest";
import {
  normalizeCheckSearch,
  buildCheckSearchHaystack,
  matchesCheckSearch,
  findDuplicateCheck,
} from "@/lib/checkRegisterSearch";

// The real-world rows behind the bug report: a $6,000 Golden Residence check
// that "0 of 446" could not find by amount, and Shanice Downer's #1888.
const GOLDEN = {
  id: "c1",
  check_number: "6104",
  bank_account_id: "ba-1",
  llc_id: "LLC-0007",
  amount: 6000,
  memo: "",
  status: "outstanding",
  check_date: "2026-07-01",
};
const GOLDEN_VENDOR = { id: "v1", display_name: "Golden Residence", legal_name: "Golden Residence LLC" };

const DOWNER = {
  id: "c2",
  check_number: "1888",
  bank_account_id: "ba-1",
  llc_id: "LLC-0003",
  amount: 1683.04,
  memo: "June reimbursement",
  status: "outstanding",
  check_date: "2026-06-14",
};
const DOWNER_VENDOR = { id: "v2", display_name: "Shanice Downer", legal_name: "" };

describe("normalizeCheckSearch", () => {
  it("lowercases and strips $ and commas, keeping the decimal point", () => {
    expect(normalizeCheckSearch("$6,000.00")).toBe("6000.00");
    expect(normalizeCheckSearch("Golden")).toBe("golden");
  });

  it("survives null/undefined", () => {
    expect(normalizeCheckSearch(null)).toBe("");
    expect(normalizeCheckSearch(undefined)).toBe("");
  });
});

describe("buildCheckSearchHaystack", () => {
  it("indexes payee, memo, check #, llc and both amount forms", () => {
    const hay = buildCheckSearchHaystack(DOWNER, DOWNER_VENDOR);
    expect(hay).toContain("shanice downer");
    expect(hay).toContain("june reimbursement");
    expect(hay).toContain("1888");
    expect(hay).toContain("llc-0003");
    expect(hay).toContain("1683.04");
  });

  it("tolerates a missing vendor (non-vendor refund payee rides in memo)", () => {
    const entry = { ...DOWNER, vendor_id: null, memo: "Refund to Jane Roe" };
    expect(buildCheckSearchHaystack(entry, undefined)).toContain("refund to jane roe");
  });
});

describe("matchesCheckSearch — amount queries (the reported bug)", () => {
  // All four spellings of $6,000.00 must find the Golden Residence check.
  it.each(["6000", "6,000", "$6,000.00", "6000.00"])("finds the $6,000 check via %s", (q) => {
    expect(matchesCheckSearch(GOLDEN, GOLDEN_VENDOR, q)).toBe(true);
  });

  it("finds check #1888 by its exact formatted amount", () => {
    expect(matchesCheckSearch(DOWNER, DOWNER_VENDOR, "$1,683.04")).toBe(true);
  });

  it("does not match an unrelated amount", () => {
    expect(matchesCheckSearch(GOLDEN, GOLDEN_VENDOR, "7250")).toBe(false);
  });
});

describe("matchesCheckSearch — check number queries", () => {
  it("finds a check by its number", () => {
    expect(matchesCheckSearch(DOWNER, DOWNER_VENDOR, "1888")).toBe(true);
  });

  // Leading zeros work in both directions because the match is plain substring.
  it("finds check 0042 by both '0042' and '42'", () => {
    const c = { ...GOLDEN, check_number: "0042", amount: 125 };
    expect(matchesCheckSearch(c, GOLDEN_VENDOR, "0042")).toBe(true);
    expect(matchesCheckSearch(c, GOLDEN_VENDOR, "42")).toBe(true);
  });
});

describe("matchesCheckSearch — existing payee/memo behaviour is unchanged", () => {
  it("still matches display_name case-insensitively", () => {
    expect(matchesCheckSearch(DOWNER, DOWNER_VENDOR, "downer")).toBe(true);
  });

  it("still matches legal_name", () => {
    expect(matchesCheckSearch(GOLDEN, GOLDEN_VENDOR, "residence llc")).toBe(true);
  });

  it("still matches memo", () => {
    expect(matchesCheckSearch(DOWNER, DOWNER_VENDOR, "reimbursement")).toBe(true);
  });

  it("an empty query matches everything", () => {
    expect(matchesCheckSearch(DOWNER, DOWNER_VENDOR, "")).toBe(true);
    expect(matchesCheckSearch(DOWNER, DOWNER_VENDOR, "   ")).toBe(true);
  });
});

describe("findDuplicateCheck", () => {
  const entries = [GOLDEN, DOWNER, { ...GOLDEN, id: "c3", check_number: "7000", status: "void" }];

  it("flags the same number on the same bank account", () => {
    const hit = findDuplicateCheck(entries, { bankAccountId: "ba-1", checkNumber: "1888" });
    expect(hit?.id).toBe("c2");
  });

  it("allows the same number on a DIFFERENT bank account", () => {
    expect(findDuplicateCheck(entries, { bankAccountId: "ba-2", checkNumber: "1888" })).toBeNull();
  });

  it("ignores void rows — voiding is what frees a number for reuse", () => {
    expect(findDuplicateCheck(entries, { bankAccountId: "ba-1", checkNumber: "7000" })).toBeNull();
  });

  it("matches on trimmed strings, not identity", () => {
    expect(findDuplicateCheck(entries, { bankAccountId: "ba-1", checkNumber: " 1888 " })?.id).toBe("c2");
    expect(findDuplicateCheck([{ ...DOWNER, check_number: 1888 }], {
      bankAccountId: "ba-1", checkNumber: "1888",
    })?.id).toBe("c2");
  });

  it("returns null when the number or account is blank", () => {
    expect(findDuplicateCheck(entries, { bankAccountId: "ba-1", checkNumber: "" })).toBeNull();
    expect(findDuplicateCheck(entries, { bankAccountId: "", checkNumber: "1888" })).toBeNull();
  });
});
