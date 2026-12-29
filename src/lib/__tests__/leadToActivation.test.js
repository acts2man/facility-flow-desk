import { describe, it, expect } from "vitest";
import { leadActivationPrefill } from "../leadToActivation.js";

const A = [
  { id: "mc", canonical: "mastercare_long_term" },
  { id: "pp", canonical: "private_pay" },
  { id: "ppf", canonical: "private_pay_full_private_pay" },
  { id: "ch", canonical: "charity_subsidy" },
];
describe("leadActivationPrefill", () => {
  it("copies primary and maps the secondary", () => {
    expect(leadActivationPrefill({ payer_alias_id: "mc", secondary_payer_alias_id: "pp" }, A)).toEqual({ payer_alias_id: "mc", resident_portion_payer_type: "private_pay" });
    expect(leadActivationPrefill({ payer_alias_id: "mc", secondary_payer_alias_id: "ch" }, A).resident_portion_payer_type).toBe("charity");
    expect(leadActivationPrefill({ secondary_payer_alias_id: "ppf" }, A)).toEqual({ resident_portion_payer_type: "private_pay" });
  });
  it("ignores unknown ids, a secondary that is not a resident portion, and no lead", () => {
    expect(leadActivationPrefill({ payer_alias_id: "gone", secondary_payer_alias_id: "mc" }, A)).toEqual({});
    expect(leadActivationPrefill(null, A)).toEqual({});
    expect(leadActivationPrefill({ payer_alias_id: "mc" }, null)).toEqual({});
  });
});
