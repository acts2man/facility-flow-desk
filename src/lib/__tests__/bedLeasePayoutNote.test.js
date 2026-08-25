import { describe, it, expect } from "vitest";
import { payoutNoteText, hasPayoutNote } from "@/lib/bedLeasePayoutNote";

describe("payoutNoteText", () => {
  it("trims surrounding whitespace", () => {
    expect(payoutNoteText("  pay to Home Care El Shamah LLC\n")).toBe("pay to Home Care El Shamah LLC");
  });

  it("keeps interior line breaks so multi-line payout instructions survive", () => {
    expect(payoutNoteText("Pay to: El Shamah LLC\nAcct 1234")).toBe("Pay to: El Shamah LLC\nAcct 1234");
  });

  it("returns '' for empty, whitespace-only, and non-string values", () => {
    for (const v of ["", "   \n ", null, undefined, 0, 42, {}, []]) {
      expect(payoutNoteText(v)).toBe("");
    }
  });
});

describe("hasPayoutNote", () => {
  it("is true only when there is real text", () => {
    expect(hasPayoutNote("pay to El Shamah")).toBe(true);
    expect(hasPayoutNote("   ")).toBe(false);
    expect(hasPayoutNote(null)).toBe(false);
  });
});
