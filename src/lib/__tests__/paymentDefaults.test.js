import { describe, it, expect } from "vitest";
import {
  bankToken, llcInitials, mmddyy, defaultPaymentReference, ledgerMethodForStaff,
} from "@/lib/paymentDefaults";

describe("bankToken", () => {
  it("reads a two-word bank as its initials", () => {
    expect(bankToken("Wells Fargo")).toBe("WF");
    expect(bankToken("Wells Fargo Bank, N.A.")).toBe("WF");
  });

  it("reads a one-word bank as its first two letters", () => {
    // A single 'C' identifies nothing on a statement.
    expect(bankToken("Chase")).toBe("CH");
  });

  it("skips joiner words", () => {
    expect(bankToken("Bank of America")).toBe("BA");
  });

  it("falls back to ACH when no bank account is selected", () => {
    // Honest: it went out by ACH from an account not named here.
    expect(bankToken(null)).toBe("ACH");
    expect(bankToken("   ")).toBe("ACH");
  });
});

describe("llcInitials", () => {
  it("uses the words that name the company, not the line of business", () => {
    expect(llcInitials("Golden Heritage Senior Care")).toBe("GH");
    expect(llcInitials("Vita Bella Elderly Care III")).toBe("VB");
    expect(llcInitials("Golden Legacy Senior Care LLC")).toBe("GL");
  });

  it("caps at three letters", () => {
    expect(llcInitials("Sierra Sunrise Serenity Shores")).toBe("SSS");
  });

  it("falls back to the whole name when every word is generic", () => {
    expect(llcInitials("Care Partners Group")).toBe("CPG");
  });

  it("returns nothing when there is no company yet", () => {
    expect(llcInitials(null)).toBe("");
    expect(llcInitials("1234")).toBe("");
  });
});

describe("mmddyy", () => {
  it("slices the calendar date the inputs already speak", () => {
    expect(mmddyy("2026-09-04")).toBe("090426");
    expect(mmddyy("2026-12-31")).toBe("123126");
  });

  it("refuses anything that is not a calendar date", () => {
    // Never round-tripped through a JS Date — that shifts the day in UTC.
    expect(mmddyy("2026-09-04T00:00:00Z")).toBe("");
    expect(mmddyy(null)).toBe("");
  });
});

describe("defaultPaymentReference", () => {
  const ARGS = {
    method: "ach",
    payDate: "2026-09-04",
    bankName: "Wells Fargo",
    llcName: "Golden Heritage Senior Care",
  };

  it("builds {BANK}-{MMDDYY}-{LLC}", () => {
    expect(defaultPaymentReference(ARGS)).toBe("WF-090426-GH");
  });

  it("suggests one for every method that has no number to copy", () => {
    for (const method of ["ach", "zelle", "cash", "other"]) {
      expect(defaultPaymentReference({ ...ARGS, method })).toBe("WF-090426-GH");
    }
  });

  it("never suggests one for a check", () => {
    // A check number is a real fact printed on a real check.
    expect(defaultPaymentReference({ ...ARGS, method: "check" })).toBe("");
  });

  it("suggests nothing before a method or a pay date exists", () => {
    expect(defaultPaymentReference({ ...ARGS, method: "" })).toBe("");
    expect(defaultPaymentReference({ ...ARGS, payDate: "" })).toBe("");
  });

  it("still reads sensibly with no bank account and no company picked", () => {
    expect(defaultPaymentReference({ ...ARGS, bankName: null, llcName: null }))
      .toBe("ACH-090426");
  });
});

describe("ledgerMethodForStaff", () => {
  it("translates the scheduling vocabulary into the ledger's", () => {
    expect(ledgerMethodForStaff("live_check")).toBe("check");
    expect(ledgerMethodForStaff("direct_deposit")).toBe("ach");
  });

  it("passes through the values both vocabularies share", () => {
    expect(ledgerMethodForStaff("check")).toBe("check");
    expect(ledgerMethodForStaff("ach")).toBe("ach");
    expect(ledgerMethodForStaff("zelle")).toBe("zelle");
    expect(ledgerMethodForStaff("cash")).toBe("cash");
  });

  it("guesses nothing for a worker with no method on file", () => {
    // Guessing ACH is how a live check is recorded as a deposit that never happened.
    expect(ledgerMethodForStaff(null)).toBe("");
    expect(ledgerMethodForStaff("payroll_pigeon")).toBe("");
  });
});
