import { describe, it, expect } from "vitest";
import {
  NO_PAYER_VALUE, buildPayerOptions, makePayerMatcher, caseMatchesPayer,
} from "../collectionsPayer";

const PP = "Private Pay (Resident's Portion)";
const mk = (i, over = {}) => ({ id: `c${i}`, payer_alias_id: "a-pp", payer_name: PP, ...over });

describe("payer filter", () => {
  it("keeps every one of 600 cases reachable under their payer and under All", () => {
    const cases = Array.from({ length: 600 }, (_, i) => mk(i));
    const match = makePayerMatcher(cases);
    const opts = buildPayerOptions(cases);
    expect(opts).toEqual([{ value: "id:a-pp", label: PP }]);
    expect(cases.filter((c) => match(c, "id:a-pp"))).toHaveLength(600);
    expect(cases.filter((c) => match(c, "all"))).toHaveLength(600);
  });

  it("finds a case with a payer id but a differing or empty name", () => {
    const cases = [mk(1), mk(2, { payer_name: "private pay (resident's portion) " }), mk(3, { payer_name: "" }), mk(4, { payer_name: "Typo Pay" })];
    const match = makePayerMatcher(cases);
    expect(buildPayerOptions(cases).filter((o) => o.value === "id:a-pp")).toHaveLength(1);
    expect(cases.filter((c) => match(c, "id:a-pp")).map((c) => c.id)).toEqual(["c1", "c2", "c3", "c4"]);
  });

  it("joins a case with no id to its payer by trimmed, case-insensitive name", () => {
    const cases = [mk(1), mk(2, { payer_alias_id: null, payer_name: `  ${PP.toUpperCase()}` })];
    const match = makePayerMatcher(cases);
    expect(cases.filter((c) => match(c, "id:a-pp"))).toHaveLength(2);
  });

  it("offers a name-only payer when no case carries its id", () => {
    const cases = [mk(1, { payer_alias_id: null, payer_name: "Kaiser" })];
    expect(buildPayerOptions(cases)).toEqual([{ value: "name:kaiser", label: "Kaiser" }]);
    expect(caseMatchesPayer(cases[0], "name:kaiser", cases)).toBe(true);
  });

  it("puts a case with no payer id or name under 'No payer' and 'All'", () => {
    const cases = [mk(1), mk(2, { payer_alias_id: null, payer_name: " " })];
    const opts = buildPayerOptions(cases);
    expect(opts[opts.length - 1]).toEqual({ value: NO_PAYER_VALUE, label: "No payer" });
    const match = makePayerMatcher(cases);
    expect(cases.filter((c) => match(c, NO_PAYER_VALUE)).map((c) => c.id)).toEqual(["c2"]);
    expect(cases.filter((c) => match(c, "all"))).toHaveLength(2);
  });

  it("omits 'No payer' when every case has a payer", () => {
    expect(buildPayerOptions([mk(1)]).some((o) => o.value === NO_PAYER_VALUE)).toBe(false);
  });
});
