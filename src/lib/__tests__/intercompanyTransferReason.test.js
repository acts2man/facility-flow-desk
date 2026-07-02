import { describe, it, expect } from "vitest";
import {
  OTHER_REASON,
  TRANSFER_REASON_PRESETS,
  DEFAULT_TRANSFER_REASON_PRESET,
  TRANSFER_REASON_OPTIONS,
  REASON_SEPARATOR,
  composeReason,
  parseReason,
  isReasonValid,
} from "@/lib/intercompanyTransferReason";

/**
 * Reason preset/compose regression tests. compose + parse are pure inverses;
 * proving them here proves BOTH the create and edit dialog flows, since both
 * read/write the same free-text reason column through these helpers.
 */

const A = "Paid into wrong bank account";
const B = "Payer sent payment to wrong LLC";

describe("constants", () => {
  it("presets are the two real reasons, with A the create default", () => {
    expect(TRANSFER_REASON_PRESETS).toEqual([A, B]);
    expect(DEFAULT_TRANSFER_REASON_PRESET).toBe(A);
  });
  it("options append the Other mode after the presets", () => {
    expect(TRANSFER_REASON_OPTIONS).toEqual([A, B, OTHER_REASON]);
  });
  it("separator is a spaced em dash", () => {
    expect(REASON_SEPARATOR).toBe(" — ");
  });
});

describe("composeReason — the three cases", () => {
  it("preset + empty details → preset text alone", () => {
    expect(composeReason({ preset: A, details: "" })).toBe(A);
    expect(composeReason({ preset: B, details: "" })).toBe(B);
  });
  it("preset + details → '<preset> — <details>'", () => {
    expect(composeReason({ preset: A, details: "check #123" })).toBe(`${A} — check #123`);
    expect(composeReason({ preset: B, details: "ACH 0042" })).toBe(`${B} — ACH 0042`);
  });
  it("Other → details text alone", () => {
    expect(composeReason({ preset: OTHER_REASON, details: "duplicate posting reversed" }))
      .toBe("duplicate posting reversed");
  });
  it("Other with empty details → empty string (validation blocks this separately)", () => {
    expect(composeReason({ preset: OTHER_REASON, details: "" })).toBe("");
  });
});

describe("parseReason", () => {
  it("preset-only string → that preset, empty details", () => {
    expect(parseReason(A)).toEqual({ preset: A, details: "" });
    expect(parseReason(B)).toEqual({ preset: B, details: "" });
  });
  it("preset-with-details string → preset + the trailing details", () => {
    expect(parseReason(`${A} — check #123`)).toEqual({ preset: A, details: "check #123" });
    expect(parseReason(`${B} — routed to LLC01`)).toEqual({ preset: B, details: "routed to LLC01" });
  });
  it("legacy free text → Other with the full text as details", () => {
    expect(parseReason("Wrong resident, moved by hand")).toEqual({
      preset: OTHER_REASON,
      details: "Wrong resident, moved by hand",
    });
  });
  it("empty / null reason → Other with empty details", () => {
    expect(parseReason("")).toEqual({ preset: OTHER_REASON, details: "" });
    expect(parseReason(null)).toEqual({ preset: OTHER_REASON, details: "" });
    expect(parseReason(undefined)).toEqual({ preset: OTHER_REASON, details: "" });
  });
  it("preset followed by a space (not the separator) is NOT a preset match", () => {
    // Only "<preset> — " (spaced em dash) splits; a plain space stays legacy.
    expect(parseReason(`${A} and more`)).toEqual({
      preset: OTHER_REASON,
      details: `${A} and more`,
    });
  });
  it("the literal string 'Other' round-trips as legacy text, not the Other mode", () => {
    // "Other" is a select value, never a preset text, so a stored "Other"
    // is treated as free text — and must survive a round-trip.
    expect(parseReason("Other")).toEqual({ preset: OTHER_REASON, details: "Other" });
  });
});

describe("round-trip property: composeReason(parseReason(r)) === r", () => {
  const cases = [
    A,
    B,
    `${A} — check #123`,
    `${B} — routed to LLC01`,
    "Wrong resident, moved by hand",
    "",
    "   ",
    "Other",
    `${A} and more`,
    `${A} — trailing space `,
    "legacy text with an — em dash inside",
  ];
  for (const r of cases) {
    it(`is lossless for ${JSON.stringify(r)}`, () => {
      expect(composeReason(parseReason(r))).toBe(r);
    });
  }
});

describe("isReasonValid", () => {
  it("a preset is always valid, with or without details", () => {
    expect(isReasonValid({ preset: A, details: "" })).toBe(true);
    expect(isReasonValid({ preset: B, details: "notes" })).toBe(true);
  });
  it("Other requires non-blank details", () => {
    expect(isReasonValid({ preset: OTHER_REASON, details: "" })).toBe(false);
    expect(isReasonValid({ preset: OTHER_REASON, details: "   " })).toBe(false);
    expect(isReasonValid({ preset: OTHER_REASON, details: "explained" })).toBe(true);
  });
});
