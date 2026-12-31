import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { rateTypeForAlias, payerBrandLabel, findAliasByPayerText, isPrimaryAlias } from "../payerCanonical";
import { scheduleFieldsFromAlias } from "../billingProfileDefaults";
import { authorizationPolicy, requiresAuthorizationDates } from "../authorizationPolicy";
import { computeHoldBillingImpact, HOSPITAL_HOLD_REASONS, requiresMasterCareNotification } from "../holdLogic";
import { friendlyDeliveryError } from "../invoiceDeliveryErrors";

const avfs = {
  id: "a", alias: "A Voice for Seniors", canonical: "a_voice_for_seniors", payment_terms_days: 30,
  invoice_schedule: "last_day_of_month", authorization_required: true, pause_logic_type: "hospitalization_only",
};
const sql = readFileSync("supabase/migrations/20261230010600_hospital_pause_and_payer_invoice_form.sql", "utf8");

describe("A Voice for Seniors payer", () => {
  it("bills a daily rate monthly, as the primary payer", () => {
    expect(rateTypeForAlias(avfs)).toBe("daily");
    expect(scheduleFieldsFromAlias(avfs)).toEqual({
      pay_terms: "net_30", rate_type: "daily", billing_type: "long_term", recurring_frequency: "monthly",
    });
    expect(isPrimaryAlias(avfs)).toBe(true);
    expect(payerBrandLabel(avfs)).toBe("A Voice for Seniors");
    expect(findAliasByPayerText("A Voice for Seniors", [avfs])).toBe(avfs);
  });

  it("records an approval start date and no end date", () => {
    const p = authorizationPolicy(avfs);
    expect([p.showStart, p.startRequired, p.showEnd, p.endRequired]).toEqual([true, true, false, false]);
    expect(p.note).not.toMatch(/SBA/);
    expect(requiresAuthorizationDates(avfs)).toBe(true);
  });

  it("every other payer keeps its rate type", () => {
    for (const c of ["mastercare_long_term", "calaim", "ils", "asc", "alta", "kaiser", "sutter", "private_pay", "charity_subsidy", "habitat_health_pace"]) {
      expect(rateTypeForAlias({ canonical: c }), c).toBe("monthly");
    }
    expect(rateTypeForAlias({ canonical: "mastercare_recuperative" })).toBe("daily");
  });
});

describe("hospital pause preview", () => {
  const impact = (holdReason, extra = {}) => computeHoldBillingImpact({
    payerCanonical: "a_voice_for_seniors", pauseLogicType: "hospitalization_only", daysOut: 3, holdReason, ...extra,
  });
  it("pauses for hospital reasons only, and never as a MasterCare hold", () => {
    for (const r of HOSPITAL_HOLD_REASONS) expect(impact(r).billingTier, r).toBe("hospital_adjusted");
    for (const r of ["awol_elopement", "signed_out_self", "other"]) expect(impact(r).billingTier, r).toBe("full");
    expect(requiresMasterCareNotification("a_voice_for_seniors", "hospitalization_only")).toBe(false);
  });
  it("uses the same reasons as the database", () => {
    const m = sql.match(/hold_reason' in \(([^)]+)\)/)[1];
    expect(m.split(",").map((x) => x.trim().replace(/'/g, "")).sort()).toEqual([...HOSPITAL_HOLD_REASONS].sort());
  });
  it("leaves other payers alone", () => {
    expect(impact("admitted_hospital", { pauseLogicType: "none", payerCanonical: "ils" }).payerType).toBe("other");
    expect(impact("admitted_hospital", { pauseLogicType: "long_term_rules", payerCanonical: "mastercare_long_term" }).payerType).toBe("long_term");
  });
});

it("shows staff why the payer's form held an invoice", () => {
  const raw = "The payer's invoice form could not be filled: the member ID is missing.";
  expect(friendlyDeliveryError({ error: raw })).toBe(`Not sent. ${raw}`);
});
