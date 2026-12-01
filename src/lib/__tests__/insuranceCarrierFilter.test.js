import { describe, it, expect } from "vitest";
import { buildCarrierOptions, residentMatchesCarriers, carrierKey } from "../insuranceCarrierFilter";

const anthem = { policy_name: "Anthem Blue Cross (Medi-Cal)" };
const aetna = { policy_name: "Aetna" };

describe("insuranceCarrierFilter", () => {
  it("empty selection means no filter", () => {
    expect(residentMatchesCarriers([aetna], [])).toBe(true);
    expect(residentMatchesCarriers([], [])).toBe(true);
    expect(residentMatchesCarriers([], undefined)).toBe(true);
  });
  it("matches case-insensitively and ignores extra spaces", () => {
    const sel = [carrierKey("anthem  blue cross (medi-cal) ")];
    expect(residentMatchesCarriers([anthem], sel)).toBe(true);
    expect(residentMatchesCarriers([aetna], sel)).toBe(false);
  });
  it("matches a resident with any one matching policy", () => {
    expect(residentMatchesCarriers([aetna, anthem], [carrierKey(anthem.policy_name)])).toBe(true);
  });
  it("two selected carriers match either", () => {
    const sel = [carrierKey("Aetna"), carrierKey(anthem.policy_name)];
    expect(residentMatchesCarriers([aetna], sel)).toBe(true);
    expect(residentMatchesCarriers([anthem], sel)).toBe(true);
    expect(residentMatchesCarriers([{ policy_name: "Kaiser" }], sel)).toBe(false);
  });
  it("a resident with no policies never matches a selection", () => {
    expect(residentMatchesCarriers([], [carrierKey("Aetna")])).toBe(false);
  });
  it("builds distinct, sorted options and drops blanks", () => {
    const opts = buildCarrierOptions([aetna, { policy_name: " aetna " }, anthem, { policy_name: "" }, {}]);
    expect(opts.map(o => o.label)).toEqual(["Aetna", "Anthem Blue Cross (Medi-Cal)"]);
  });
});
