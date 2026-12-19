// Vacancy Tracker grey box = NEEDS BILLING REVIEW (owner decision 2026-10-21).
// Rule: NO profile with status 'active' AND (an ended recuperative OR no
// profile at all). Status only — billing_active / end_date / soft-delete are
// not read. Colour/label only; Occupied / Vacant / Occupancy % never read it.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { billingReviewReason, buildBillingReviewMap, isRecuperativeProfile } from "@/lib/billingReview";
import { getBedStatus, getBedStatusColor, BED_STATUS_META, BED_STATUS_LEGEND, OCCUPIED_STATUSES, isNotInUseBed } from "@/lib/bedStatusColor";

const root = path.resolve(__dirname, "../../..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");

const RECUP_ALIAS = "alias-recup";
const LT_ALIAS = "alias-lt";
const aliasMap = {
  [RECUP_ALIAS]: { id: RECUP_ALIAS, canonical: "mastercare_recuperative" },
  [LT_ALIAS]: { id: LT_ALIAS, canonical: "mastercare_long_term" },
};
const recup = (status, extra = {}) => ({ resident_id: "r1", payer_alias_id: RECUP_ALIAS, billing_type: "recuperative", status, ...extra });
const longTerm = (status, extra = {}) => ({ resident_id: "r1", payer_alias_id: LT_ALIAS, billing_type: "long_term", status, ...extra });

const occupiedBed = { bed: { status: "occupied" }, assignment: { status: "active" }, resident: { id: "r1" } };

describe("billingReviewReason (the rule)", () => {
  it("ended recup + no active profile = grey (Recup Ended)", () => {
    expect(billingReviewReason([recup("ended")], aliasMap)).toBe("recup_ended");
  });

  it("ended recup + active Long-Term = not grey", () => {
    expect(billingReviewReason([recup("ended"), longTerm("active")], aliasMap)).toBeNull();
  });

  it("no profile at all = grey (No Billing Profile)", () => {
    expect(billingReviewReason([], aliasMap)).toBe("no_profile");
  });

  it("active status but billing_active=false = not grey (status only)", () => {
    expect(billingReviewReason([{ resident_id: "r1", payer_type: "Kaiser", status: "active", billing_active: false }], aliasMap)).toBeNull();
  });

  it("active profile with a past end_date or soft-delete flag still counts as active", () => {
    expect(billingReviewReason([longTerm("active", { end_date: "2020-01-01", is_soft_deleted: true })], aliasMap)).toBeNull();
  });

  it("only inactive / ended non-recup profiles = not grey", () => {
    expect(billingReviewReason([longTerm("ended"), { resident_id: "r1", billing_type: "private_pay", status: "inactive" }], aliasMap)).toBeNull();
  });

  it("an inactive (not ended) recup alone = not grey", () => {
    expect(billingReviewReason([recup("inactive")], aliasMap)).toBeNull();
  });

  it("recuperative is recognised by billing_type, canonical alias or legacy payer_type", () => {
    expect(isRecuperativeProfile({ billing_type: "recuperative" }, {})).toBe(true);
    expect(isRecuperativeProfile({ payer_alias_id: RECUP_ALIAS }, aliasMap)).toBe(true);
    expect(isRecuperativeProfile({ payer_type: "MasterCare_Recoup" }, {})).toBe(true);
    expect(isRecuperativeProfile({ payer_type: "MasterCare_Recuperative" }, {})).toBe(true);
    expect(isRecuperativeProfile({ payer_alias_id: LT_ALIAS, billing_type: "long_term" }, aliasMap)).toBe(false);
  });

  it("buildBillingReviewMap only covers the residents passed in", () => {
    const profiles = [recup("ended"), { resident_id: "r2", status: "active" }];
    const map = buildBillingReviewMap(["r1", "r2", "r3"], profiles, aliasMap);
    expect([...map.entries()]).toEqual([["r1", "recup_ended"], ["r3", "no_profile"]]);
    expect(buildBillingReviewMap([], profiles, aliasMap).size).toBe(0);
  });
});

describe("bed colour (shared helper, desktop + mobile)", () => {
  it("billing review is grey with the reason as the label", () => {
    const c = getBedStatusColor({ ...occupiedBed, billingReview: "recup_ended" });
    expect(c.status).toBe("billing_review");
    expect(c.color).toBe("#d1d5db");
    expect(c.label).toBe("Recup Ended");
    expect(getBedStatusColor({ ...occupiedBed, billingReview: "no_profile" }).label).toBe("No Billing Profile");
  });

  it("hold + billing review = orange (on hold wins); still an occupied, resident card", () => {
    expect(getBedStatus({ ...occupiedBed, isOnHold: true, billingReview: "recup_ended" })).toBe("on_hold");
    expect(getBedStatus({ ...occupiedBed, billingReview: "recup_ended" })).toBe("billing_review");
    expect(getBedStatus({ ...occupiedBed, isOnHold: true })).toBe("on_hold");
    expect(OCCUPIED_STATUSES.has("billing_review")).toBe(true);
  });

  it("no review reason = unchanged colours", () => {
    expect(getBedStatus({ ...occupiedBed })).toBe("filled");
    expect(getBedStatus({ ...occupiedBed, payerColor: "blue" })).toBe("ils_kaiser");
  });

  it("a vacant or reserved bed is never billing review", () => {
    expect(getBedStatus({ bed: { status: "vacant" }, assignment: null, billingReview: "no_profile" })).toBe("vacant");
    expect(getBedStatus({ bed: { status: "reserved" }, assignment: { status: "reserved" }, billingReview: "no_profile" })).toBe("reserved");
  });

  it("not-in-use bed.status still works, in a darker slate, not the grey", () => {
    for (const s of ["maintenance", "not_in_use", "out_of_service", "not_available"]) {
      expect(getBedStatus({ bed: { status: s }, assignment: { status: "active" }, billingReview: "no_profile" })).toBe("not_available");
      expect(isNotInUseBed({ status: s })).toBe(true);
    }
    expect(isNotInUseBed({ status: "occupied" })).toBe(false);
    expect(BED_STATUS_META.not_available.color).not.toBe(BED_STATUS_META.billing_review.color);
    expect(BED_STATUS_META.not_available.color).toBe("#475569");
  });

  it("legend lists billing review, and not-in-use last", () => {
    const keys = BED_STATUS_LEGEND.map((s) => s.status);
    expect(keys).toContain("billing_review");
    expect(keys[keys.length - 1]).toBe("not_available");
  });
});

describe("pages", () => {
  const occ = read("src/pages/Occupancy.jsx");

  it("desktop legend: NEEDS BILLING REVIEW, and NOT IN USE only when a bed has that status", () => {
    expect(occ).toMatch(/"NEEDS BILLING REVIEW"/);
    expect(occ).not.toMatch(/NOT AVAILABLE \/ NOT IN USE/);
    expect(occ).toMatch(/\.\.\.\(hasNotInUseBed \? \[\{ label: "NOT IN USE"/);
  });

  it("desktop hold card lists the billing review reason", () => {
    expect(occ).toMatch(/\{isOnHold && billingReview && \(/);
  });

  it("Occupied / Vacant / Occupancy % lines never read billing review", () => {
    for (const line of occ.split("\n").filter((l) => /countBookableOpenings\(|occupiedBeds\s*=|const occupied\s*=|const vacant\s*=|vacantBeds\s*=|const pct\s*=/.test(l))) {
      expect(line).not.toMatch(/billingReview|BillingReview/);
    }
  });

  it("desktop scopes the rule to residents placed in MAIN homes", () => {
    expect(occ).toMatch(/\.filter\(a => mainFacilityIds\.has\(facilityIdByBedId\.get\(a\.bed_id\)\)\)\s*\n\s*\.map\(a => a\.resident_id\);\s*\n\s*return buildBillingReviewMap/);
  });

  it("mobile uses the same rule, main homes only", () => {
    const mob = read("src/pages/MobileFacilityDetail.jsx");
    expect(mob).toMatch(/buildBillingReviewMap/);
    expect(mob).toMatch(/facility\?\.facility_type !== "main"\) return new Map\(\)/);
    expect(mob).toMatch(/billingReview,\s*\n\s*\}\);/);
  });
});
