import { describe, it, expect } from "vitest";
import { ictBankMemo, ictBankMemoMeta } from "@/lib/ictBankMemo";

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

describe("ictBankMemo — multi-resident (group) branch", () => {
  it("uses the group reference when residentCount > 1 (no last name, no home #)", () => {
    const memo = ictBankMemo({
      reasonLabel: "Paid into wrong bank account",
      groupReference: "Check 5567",
      residentCount: 3,
    });
    expect(memo).toBe("MC MISAPPLIED - CHECK 5567");
  });

  it("falls to the group branch when there is no last name, even at residentCount 1", () => {
    const memo = ictBankMemo({
      reasonLabel: "Internal deposit error (our mistake)",
      lastName: "",
      groupReference: "grp-abc",
      residentCount: 1,
    });
    expect(memo).toBe("INTERNAL ERR - GRP-ABC");
  });

  it("returns null in the group branch when the group reference is empty", () => {
    expect(ictBankMemo({
      reasonLabel: "Paid into wrong bank account",
      groupReference: "   ",
      residentCount: 4,
    })).toBeNull();
  });

  it("returns null in the group branch when the reason maps to no prefix", () => {
    expect(ictBankMemo({
      reasonLabel: "Consulting Fees",
      groupReference: "Check 5567",
      residentCount: 3,
    })).toBeNull();
  });

  it("truncates ONLY the group reference to stay ≤35 chars", () => {
    // head "MC MISAPPLIED - " is 16 chars → 19-char budget for the middle.
    const memo = ictBankMemo({
      reasonLabel: "Paid into wrong bank account",
      groupReference: "CORRECTIVE-BATCH-2026-07",
      residentCount: 5,
    });
    expect(memo.length).toBeLessThanOrEqual(35);
    expect(memo.startsWith("MC MISAPPLIED - ")).toBe(true);
    expect(memo).toBe("MC MISAPPLIED - CORRECTIVE-BATCH-20");
    expect(memo).toHaveLength(35);
  });

  it("prefers the single branch (last name + home #) at residentCount 1 with a last name", () => {
    const memo = ictBankMemo({
      reasonLabel: "Paid into wrong bank account",
      lastName: "Smith",
      homeNumber: 13,
      groupReference: "ignored when single",
      residentCount: 1,
    });
    expect(memo).toBe("MC MISAPPLIED - SMITH #13");
  });
});

describe("ictBankMemoMeta", () => {
  it("returns { text, wasTruncated:false } for a memo that fits", () => {
    const meta = ictBankMemoMeta({ reasonLabel: "Paid into wrong bank account", lastName: "Smith", homeNumber: 13 });
    expect(meta).toEqual({ text: "MC MISAPPLIED - SMITH #13", wasTruncated: false });
  });

  it("returns wasTruncated:true (text still ≤35) when an over-length reference is cut", () => {
    const meta = ictBankMemoMeta({
      reasonLabel: "Paid into wrong bank account",
      groupReference: "CORRECTIVE-BATCH-2026-07",
      residentCount: 5,
    });
    expect(meta.wasTruncated).toBe(true);
    expect(meta.text).toBe("MC MISAPPLIED - CORRECTIVE-BATCH-20");
    expect(meta.text.length).toBeLessThanOrEqual(35);
  });

  it("matches ictBankMemo()'s string for the same args", () => {
    const args = { reasonLabel: "Internal deposit error (our mistake)", lastName: "Jones", homeNumber: 7 };
    expect(ictBankMemoMeta(args).text).toBe(ictBankMemo(args));
  });

  it("returns { text:null, wasTruncated:false } when no memo applies", () => {
    expect(ictBankMemoMeta({ reasonLabel: "Consulting Fees", lastName: "Smith" }))
      .toEqual({ text: null, wasTruncated: false });
  });

  it("the default multi-mode reference 'ICT <date>' fits without truncation", () => {
    // "MC MISAPPLIED - " (16) + "ICT 2026-07-07" (14) = 30 ≤ 35.
    const meta = ictBankMemoMeta({
      reasonLabel: "Paid into wrong bank account",
      groupReference: "ICT 2026-07-07",
      residentCount: 3,
    });
    expect(meta).toEqual({ text: "MC MISAPPLIED - ICT 2026-07-07", wasTruncated: false });
  });
});
