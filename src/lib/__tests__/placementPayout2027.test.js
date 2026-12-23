import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  PLACEMENT_PAYEES, SPLIT_PAYEES, PLACEMENT_INDIVIDUAL_START, isIndividualEra, needsReviewReason, PAYEE_MECHANISMS, payMethodsFor,
} from "@/lib/placementPayouts";
import { SENIOR_ADVISORS } from "@/lib/leadCardFields";

const SQL = readFileSync("supabase/migrations/20261216075000_placement_payout_individual_payee_2027.sql", "utf8");

describe("2027 individual placement payee", () => {
  it("the page's start date and payee list match the migration", () => {
    expect(SQL).toMatch(/placement_payout_individual_start\(\)\s*returns date language sql immutable set search_path = public as \$\$ select date '2027-01-01' \$\$/);
    expect(PLACEMENT_INDIVIDUAL_START).toBe("2027-01-01");
    expect(SQL).toMatch(/payee in \('Mike Her', 'Jose Aranda', 'Cortney Hunley'\)/);
    expect(PLACEMENT_PAYEES).toEqual(["Mike Her", "Jose Aranda", "Cortney Hunley"]);
    expect(SPLIT_PAYEES).toEqual(["Mike Her", "Jose Aranda"]);
    expect([...SENIOR_ADVISORS].sort()).toEqual([...PLACEMENT_PAYEES].sort());
  });
  it("Cortney is a 1099 contractor, paid by ACH only", () => {
    expect(SQL).toMatch(/when 'Cortney Hunley' then 'contractor'/);
    expect(PAYEE_MECHANISMS["Cortney Hunley"]).toBe("contractor");
    expect(payMethodsFor({ kind: "line", mechanism: "contractor" }).map((m) => m.value)).toEqual(["ach"]);
  });
  it("the era is keyed on the move-in date", () => {
    expect(isIndividualEra("2026-12-31")).toBe(false);
    expect(isIndividualEra("2027-01-01")).toBe(true);
    expect(isIndividualEra(null)).toBe(false);
  });
  it("Needs review explains a blank or unknown advisor on a 2027 record", () => {
    expect(needsReviewReason({ source: "Self", move_in_date: "2027-01-05", assigned_agent: null })).toMatch(/Senior Advisor is blank/);
    expect(needsReviewReason({ source: "Self", move_in_date: "2027-01-05", assigned_agent: "Other" })).toMatch(/is not Mike Her/);
    expect(needsReviewReason({ source: "APFM", using_agent: true, move_in_date: "2027-01-05", assigned_agent: "" })).toMatch(/Senior Advisor is blank/);
    expect(needsReviewReason({ source: "referral", move_in_date: "2027-01-05", assigned_agent: null })).toMatch(/not one of the decided sources/);
    // A known advisor, or a 2026 record, falls through to the source wording.
    expect(needsReviewReason({ source: null, move_in_date: "2027-01-05", assigned_agent: "Cortney Hunley" })).toBe("Source is blank");
    expect(needsReviewReason({ source: null, move_in_date: "2026-12-05", assigned_agent: null })).toBe("Source is blank");
  });
});
