import { describe, it, expect } from "vitest";
import {
  NOT_ATTRIBUTED_LABEL,
  isUnattributedPayer,
  payerNameLabel,
  resolveChildPayer,
} from "../collectionsPayer";

// The attribution rule for collections child records, mirroring what
// log_collection_effort applies server-side:
//   1. specific invoice named  → that invoice's payer
//   2. exactly ONE case payer  → that payer
//   3. otherwise               → null
// The case's own payer_alias_id is never a valid source: it is only whoever
// owned the oldest overdue invoice, so copying it invents an attribution.
const ALIASES = {
  "alias-pp": "Private Pay (Resident's Portion)",
  "alias-mc": "MasterCare Long-Term",
};

describe("resolveChildPayer", () => {
  it("rule 1: uses the named invoice's payer, filling the name from the alias map", () => {
    const out = resolveChildPayer({
      invoice: { id: "inv-1", payer_alias_id: "alias-mc" },
      aliasNameById: ALIASES,
    });
    expect(out).toEqual({ payer_alias_id: "alias-mc", payer_name: "MasterCare Long-Term" });
  });

  it("rule 1: ignores the case payer set entirely when an invoice is named", () => {
    const out = resolveChildPayer({
      invoice: { id: "inv-1", payer_alias_id: "alias-mc" },
      aliasNameById: ALIASES,
      casePayers: [{ payer_alias_id: "alias-pp", payer_name: ALIASES["alias-pp"] }],
    });
    expect(out.payer_alias_id).toBe("alias-mc");
  });

  it("returns nulls when an invoice is named but itself carries no payer", () => {
    const out = resolveChildPayer({
      invoice: { id: "inv-1", payer_alias_id: null },
      aliasNameById: ALIASES,
      casePayers: [{ payer_alias_id: "alias-pp", payer_name: ALIASES["alias-pp"] }],
    });
    expect(out).toEqual({ payer_alias_id: null, payer_name: null });
  });

  it("rule 2: uses the sole payer when the case has exactly one", () => {
    const out = resolveChildPayer({
      aliasNameById: ALIASES,
      casePayers: [
        { payer_alias_id: "alias-pp", payer_name: ALIASES["alias-pp"] },
        { payer_alias_id: "alias-pp", payer_name: ALIASES["alias-pp"] },
      ],
    });
    expect(out).toEqual({ payer_alias_id: "alias-pp", payer_name: ALIASES["alias-pp"] });
  });

  it("rule 3: leaves the payer null when the case spans two payers", () => {
    const out = resolveChildPayer({
      aliasNameById: ALIASES,
      casePayers: [
        { payer_alias_id: "alias-pp", payer_name: ALIASES["alias-pp"] },
        { payer_alias_id: "alias-mc", payer_name: ALIASES["alias-mc"] },
      ],
    });
    expect(out).toEqual({ payer_alias_id: null, payer_name: null });
  });

  it("rule 3: leaves the payer null when nothing is known", () => {
    expect(resolveChildPayer()).toEqual({ payer_alias_id: null, payer_name: null });
    expect(resolveChildPayer({ casePayers: [] })).toEqual({ payer_alias_id: null, payer_name: null });
  });
});

describe("payerNameLabel", () => {
  it("renders a real payer name unchanged", () => {
    expect(payerNameLabel("MasterCare Long-Term")).toBe("MasterCare Long-Term");
  });

  it("renders null / empty / whitespace as Not attributed, never blank", () => {
    expect(payerNameLabel(null)).toBe(NOT_ATTRIBUTED_LABEL);
    expect(payerNameLabel(undefined)).toBe(NOT_ATTRIBUTED_LABEL);
    expect(payerNameLabel("")).toBe(NOT_ATTRIBUTED_LABEL);
    expect(payerNameLabel("   ")).toBe(NOT_ATTRIBUTED_LABEL);
  });
});

describe("isUnattributedPayer", () => {
  it("is true only when both the alias id and the name are absent", () => {
    expect(isUnattributedPayer({ payer_alias_id: null, payer_name: null })).toBe(true);
    expect(isUnattributedPayer({})).toBe(true);
    expect(isUnattributedPayer({ payer_alias_id: "alias-mc", payer_name: null })).toBe(false);
    expect(isUnattributedPayer({ payer_alias_id: null, payer_name: "MasterCare Long-Term" })).toBe(false);
  });
});
