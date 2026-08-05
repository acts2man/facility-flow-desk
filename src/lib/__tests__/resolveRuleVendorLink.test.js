import { describe, it, expect } from "vitest";
import { resolveRuleVendorLink } from "@/lib/codingSort";

// rule → vendor → staff. vendor_rule has no staff column, so a contractor's
// 1099 attribution is only reachable through vendor.staff_id, and only when the
// staff row is ACTIVE (AllocationRow's picker lists active staff only).

const ACTIVE_STAFF = { id: "staff-filipe", status: "active" };
const TERMINATED_STAFF = { id: "staff-gone", status: "terminated" };

const CONTRACTOR = {
  id: "v-filipe",
  display_name: "Filipe Naikaso",
  payee_type: "1099_contractor",
  staff_id: "staff-filipe",
};
// Real shape from the live data: a contractor payee that was never provisioned
// from a staff record, so there is nothing to attribute to.
const CONTRACTOR_NO_STAFF = {
  id: "v-murphy",
  display_name: "Murphy Gant",
  payee_type: "1099_contractor",
  staff_id: null,
};
const CORPORATE = { id: "v-pge", display_name: "PG&E", payee_type: "vendor_corporate" };
const CONTRACTOR_INACTIVE_STAFF = {
  id: "v-gone",
  display_name: "Former Contractor",
  payee_type: "1099_contractor",
  staff_id: "staff-gone",
};

const VENDORS = [CONTRACTOR, CONTRACTOR_NO_STAFF, CORPORATE, CONTRACTOR_INACTIVE_STAFF];
const STAFF = [ACTIVE_STAFF, TERMINATED_STAFF];

describe("resolveRuleVendorLink", () => {
  it("returns nothing for a rule with no vendor_id", () => {
    expect(resolveRuleVendorLink(null, VENDORS, STAFF)).toEqual({
      vendor: null,
      staffId: null,
      resolved: false,
      staffPending: false,
    });
  });

  it("resolves an active contractor to both the vendor and its staff id", () => {
    const r = resolveRuleVendorLink("v-filipe", VENDORS, STAFF);
    expect(r.vendor).toBe(CONTRACTOR);
    expect(r.staffId).toBe("staff-filipe");
    expect(r.resolved).toBe(true);
    expect(r.staffPending).toBe(false);
  });

  it("resolves the vendor but no staff when the contractor has no staff record", () => {
    const r = resolveRuleVendorLink("v-murphy", VENDORS, STAFF);
    expect(r.vendor).toBe(CONTRACTOR_NO_STAFF);
    expect(r.staffId).toBeNull();
    expect(r.resolved).toBe(true);
    expect(r.staffPending).toBe(false);
  });

  it("never sets staff for a non-contractor vendor", () => {
    const r = resolveRuleVendorLink("v-pge", VENDORS, STAFF);
    expect(r.vendor).toBe(CORPORATE);
    expect(r.staffId).toBeNull();
    expect(r.resolved).toBe(true);
  });

  it("never sets staff when the linked staff row is inactive", () => {
    // Prefilling this would set an id the active-only picker cannot render.
    const r = resolveRuleVendorLink("v-gone", VENDORS, STAFF);
    expect(r.vendor).toBe(CONTRACTOR_INACTIVE_STAFF);
    expect(r.staffId).toBeNull();
    expect(r.staffPending).toBe(false);
  });

  it("reports staffPending only while the staff list is still empty", () => {
    // Unloaded staff list — the hop is unfinished, not absent, so the caller
    // knows to retry once the fetch settles.
    expect(resolveRuleVendorLink("v-filipe", VENDORS, []).staffPending).toBe(true);
    // A contractor with no staff_id can never resolve one; never pend on it.
    expect(resolveRuleVendorLink("v-murphy", VENDORS, []).staffPending).toBe(false);
    expect(resolveRuleVendorLink("v-pge", VENDORS, []).staffPending).toBe(false);
  });

  it("reports unresolved (not empty) when the vendor list has not loaded", () => {
    const r = resolveRuleVendorLink("v-filipe", [], STAFF);
    expect(r.resolved).toBe(false);
    expect(r.vendor).toBeNull();
  });

  it("tolerates null/undefined lists", () => {
    expect(resolveRuleVendorLink("v-filipe", null, null).resolved).toBe(false);
    expect(resolveRuleVendorLink("v-filipe", VENDORS, null).staffId).toBeNull();
  });
});
