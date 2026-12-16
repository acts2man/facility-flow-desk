// @vitest-environment jsdom
// The Administrator Overseer's resident page shows the SAME ActiveHoldBanner the staff page shows, for an ACTIVE hold only,
// using the hold list the page already loads. Display only: no "View hold history" link (she has no hold history list).
import { describe, it, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import ActiveHoldBanner from "@/components/billing/ActiveHoldBanner";

const view = readFileSync("src/components/residents/OverseerResidentView.jsx", "utf8");
const staff = readFileSync("src/pages/ResidentDetail.jsx", "utf8");
const html = (holdEvent) => renderToStaticMarkup(<ActiveHoldBanner holdEvent={holdEvent} />);
const hold = (over = {}) => ({ status: "active", hold_reason: "emergency_room", hold_start: new Date(Date.now() - 3 * 86400000).toISOString(), payer_name: "MasterCare Long-Term", ...over });

describe("overseer ActiveHoldBanner", () => {
  it("appears for an active hold: reason, how long, payer name", () => {
    const out = html(hold());
    expect(out).toContain("On Hold");
    expect(out).toContain("Emergency Room");
    expect(out).toContain("Out 3 days");
    expect(out).toContain("MasterCare Long-Term");
  });
  it("shows no payer text when the hold has none, and never a history link without a handler", () => {
    const out = html(hold({ payer_name: null }));
    expect(out).toContain("On Hold");
    expect(out).not.toContain("MasterCare");
    expect(out).not.toContain("View hold history");
  });
  it("renders nothing when there is no hold", () => {
    expect(html(null)).toBe("");
    expect(html(undefined)).toBe("");
  });
  it("her page feeds it only the ACTIVE hold; \"View hold history\" opens her Hold History tab (a returned hold never shows the banner)", () => {
    expect(view).toContain('const activeHoldEvent = holdEvents.find(e => e.status === "active");');
    expect(view).toContain('<ActiveHoldBanner holdEvent={activeHoldEvent} onViewHistory={() => setActiveTab("holds")} />');
    expect(view).toContain('import ActiveHoldBanner from "@/components/billing/ActiveHoldBanner"');
  });
  it("is the staff page's own component, not a copy", () => {
    expect(staff).toContain('import ActiveHoldBanner from "@/components/billing/ActiveHoldBanner"');
  });
});
