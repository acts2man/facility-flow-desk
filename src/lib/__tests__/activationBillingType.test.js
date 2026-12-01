// Regression guard: Activation failed with
//   new row for relation "billing_profile" violates check constraint
//   "billing_profile_billing_type_check"
// when a MasterCare Long-Term resident was activated with the Charity / Subsidy
// secondary. The wizard copied payer_alias.billing_type ("calendar_based") onto
// the secondary billing_profile. That is a different vocabulary: the live CHECK
// on billing_profile.billing_type only allows the five values below.
//
// Allowed list read from live (pg_get_constraintdef) on 2026-11-19.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { CANONICAL_TO_BILLING_TYPE } from "@/lib/billingProfileDefaults";

const ALLOWED = ["recuperative", "long_term", "private_pay", "supplemental", "other"];

describe("billing_profile.billing_type values", () => {
  it("every canonical mapping lands on a value the live CHECK allows", () => {
    for (const [canonical, billingType] of Object.entries(CANONICAL_TO_BILLING_TYPE)) {
      expect(ALLOWED, `${canonical} -> ${billingType}`).toContain(billingType);
    }
  });

  it("charity_subsidy maps to supplemental", () => {
    expect(CANONICAL_TO_BILLING_TYPE.charity_subsidy).toBe("supplemental");
  });

  it("the wizard's Charity secondary no longer copies the alias's billing_type", () => {
    const src = readFileSync("src/pages/ActivationWizard.jsx", "utf8");
    expect(src).not.toMatch(/billing_type:\s*charityAlias\.billing_type/);
    expect(src).toMatch(
      /billing_type:\s*CANONICAL_TO_BILLING_TYPE\[charityAlias\.canonical\]\s*\?\?\s*"supplemental"/
    );
  });
});
