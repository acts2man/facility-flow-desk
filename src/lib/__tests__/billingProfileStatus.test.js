import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  BILLING_PROFILE_STATUSES,
  PROFILE_HISTORY_SOURCES,
  billingProfileStatusLabel,
  profileDeleteBlock,
} from "@/lib/billingProfileStatus";

const zero = Object.fromEntries(PROFILE_HISTORY_SOURCES.map((s) => [s.table, 0]));

describe("billing profile statuses", () => {
  it("offers exactly the four statuses billing_profile_status_check allows", () => {
    expect(BILLING_PROFILE_STATUSES.map((s) => s.value)).toEqual(["active", "inactive", "paused", "ended"]);
  });
  it("labels every status, including unknown ones", () => {
    expect(billingProfileStatusLabel("ended")).toBe("Ended");
    expect(billingProfileStatusLabel("paused")).toBe("Paused");
    expect(billingProfileStatusLabel(null)).toBe("Active");
    expect(billingProfileStatusLabel("weird")).toBe("Weird");
  });
  it("the edit dialog and the Billing Profiles page use the shared list", () => {
    const root = path.resolve(__dirname, "../../..");
    const section = fs.readFileSync(path.join(root, "src/components/billing/BillingProfileSection.jsx"), "utf8");
    const page = fs.readFileSync(path.join(root, "src/pages/BillingProfiles.jsx"), "utf8");
    expect(section).toMatch(/BILLING_PROFILE_STATUSES\.map/);
    expect(page).toMatch(/BILLING_PROFILE_STATUSES\.map/);
    // An ended profile must never be saved with recurring still on.
    expect(section).toMatch(/payload\.status === 'ended'/);
  });
});

describe("profileDeleteBlock", () => {
  it("allows delete only when every history count is zero", () => {
    expect(profileDeleteBlock(zero)).toEqual({ blocked: false, reason: null });
  });
  it("blocks and names what was found", () => {
    const r = profileDeleteBlock({ ...zero, accounting_invoice: 3, resident_hold_event: 1 });
    expect(r.blocked).toBe(true);
    expect(r.reason).toContain("3 invoices");
    expect(r.reason).toContain("1 hold record");
    expect(r.reason).toContain("Ended");
  });
  it("fails closed when a count could not be read", () => {
    expect(profileDeleteBlock({ ...zero, resident_autopay: null }).blocked).toBe(true);
    expect(profileDeleteBlock({}).blocked).toBe(true);
    expect(profileDeleteBlock(undefined).blocked).toBe(true);
  });
});
