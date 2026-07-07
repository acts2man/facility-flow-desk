import { describe, it, expect } from "vitest";
import { ictBankMemo } from "@/lib/ictBankMemo";

describe("ictBankMemo — prefix mapping", () => {
  it('"Paid into wrong bank account" → MC MISAPPLIED', () => {
    expect(ictBankMemo({ reasonLabel: "Paid into wrong bank account", lastName: "Smith", homeNumber: 13 }))
      .toBe("MC MISAPPLIED - SMITH #13");
  });

  it('"Payer sent payment to wrong LLC" → MC MISAPPLIED', () => {
    expect(ictBankMemo({ reasonLabel: "Payer sent payment to wrong LLC", lastName: "Smith", homeNumber: 13 }))
      .toBe("MC MISAPPLIED - SMITH #13");
  });

  it('"Internal deposit error (our mistake)" → INTERNAL ERR', () => {
    expect(ictBankMemo({ reasonLabel: "Internal deposit error (our mistake)", lastName: "Jones", homeNumber: 7 }))
      .toBe("INTERNAL ERR - JONES #7");
  });

  it("matches case-insensitively on the trimmed label", () => {
    expect(ictBankMemo({ reasonLabel: "  paID iNTo WRONG bank ACCOUNT  ", lastName: "Smith", homeNumber: 13 }))
      .toBe("MC MISAPPLIED - SMITH #13");
  });
});

describe("ictBankMemo — no-memo reasons", () => {
  it.each([
    "Consulting Fees",
    "Intercompany Loan",
    "Some totally custom reason",
    "",
    undefined,
  ])("returns null for %p", (reasonLabel) => {
    expect(ictBankMemo({ reasonLabel, lastName: "Smith", homeNumber: 13 })).toBeNull();
  });
});

describe("ictBankMemo — empty last name", () => {
  it("returns null when lastName is empty", () => {
    expect(ictBankMemo({ reasonLabel: "Paid into wrong bank account", lastName: "", homeNumber: 13 })).toBeNull();
  });
  it("returns null when lastName is null", () => {
    expect(ictBankMemo({ reasonLabel: "Paid into wrong bank account", lastName: null, homeNumber: 13 })).toBeNull();
  });
  it("returns null when lastName is only whitespace", () => {
    expect(ictBankMemo({ reasonLabel: "Paid into wrong bank account", lastName: "   ", homeNumber: 13 })).toBeNull();
  });
});

describe("ictBankMemo — home suffix", () => {
  it("omits the suffix when homeNumber is null", () => {
    expect(ictBankMemo({ reasonLabel: "Paid into wrong bank account", lastName: "Smith", homeNumber: null }))
      .toBe("MC MISAPPLIED - SMITH");
  });
  it("omits the suffix when homeNumber is an empty/whitespace string", () => {
    expect(ictBankMemo({ reasonLabel: "Paid into wrong bank account", lastName: "Smith", homeNumber: "  " }))
      .toBe("MC MISAPPLIED - SMITH");
  });
  it("accepts a string home number", () => {
    expect(ictBankMemo({ reasonLabel: "Paid into wrong bank account", lastName: "Smith", homeNumber: "23" }))
      .toBe("MC MISAPPLIED - SMITH #23");
  });
});

describe("ictBankMemo — 35-char cap", () => {
  it("truncates ONLY the last name; keeps prefix + home suffix, ends with the home number", () => {
    const memo = ictBankMemo({
      reasonLabel: "Paid into wrong bank account",
      lastName: "FEATHERSTONE-WILLIAMSON",
      homeNumber: 13,
    });
    expect(memo.length).toBeLessThanOrEqual(35);
    expect(memo.startsWith("MC MISAPPLIED - ")).toBe(true);
    expect(memo.endsWith(" #13")).toBe(true);
    expect(memo).toBe("MC MISAPPLIED - FEATHERSTONE-WI #13");
    expect(memo).toHaveLength(35);
  });

  it("a memo that exactly fits is not altered", () => {
    // "MC MISAPPLIED - " (16) + "TWELVECHARSXX" (13) + " #99" (4) = 33
    const memo = ictBankMemo({ reasonLabel: "Paid into wrong bank account", lastName: "TwelveCharsXX", homeNumber: 99 });
    expect(memo).toBe("MC MISAPPLIED - TWELVECHARSXX #99");
    expect(memo.length).toBeLessThanOrEqual(35);
  });

  it("never leaves a trailing space", () => {
    const memo = ictBankMemo({
      reasonLabel: "Paid into wrong bank account",
      lastName: "FEATHERSTONE-WILLIAMSON",
      homeNumber: null,
    });
    expect(memo.length).toBeLessThanOrEqual(35);
    expect(/\s$/.test(memo)).toBe(false);
  });
});
