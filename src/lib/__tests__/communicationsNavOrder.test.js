import { describe, it, expect } from "vitest";
import { GROUP_ORDER, ALL_NAV_ITEMS, buildNavGroups } from "@/lib/navConfig";

// Communications is the FIRST collapsible group in the sidebar, directly above
// Alerts (owner decision 2026-11-24). Its CONTENTS are unchanged.
describe("Communications is the first collapsible sidebar group", () => {
  it("sits immediately before Alerts, with only the ungrouped slot above it", () => {
    const comms = GROUP_ORDER.indexOf("Communications");
    const alerts = GROUP_ORDER.indexOf("Alerts");
    expect(comms).toBeGreaterThan(-1);
    expect(GROUP_ORDER[0]).toBe(null);   // Dashboard / Team Hub / Help & Support / Tasks / Links / Licensing
    expect(comms).toBe(1);               // the first NAMED (collapsible) group
    expect(alerts).toBe(comms + 1);      // directly above Alerts
  });

  it("appears exactly once in GROUP_ORDER", () => {
    expect(GROUP_ORDER.filter((g) => g === "Communications")).toHaveLength(1);
  });

  it("leaves every other group in its previous relative order", () => {
    // The old order, with Communications removed from its old slot.
    expect(GROUP_ORDER.filter((g) => g !== "Communications")).toEqual([
      null, "Alerts", "Placement", "Residents", "Facilities", "Workforce", "Payroll",
      "Executive", "Compliance", "Billing", "Bank Activity", "Reports", "Setup",
      "Documents", "System", "System Settings",
    ]);
  });

  it("holds Chat directly under Emails, then the other three items", () => {
    const items = ALL_NAV_ITEMS.filter((i) => i.group === "Communications").map((i) => i.label);
    expect(items).toEqual(["Emails", "Chat", "Contacts", "IVR System", "Call Recordings"]);
  });

  it("renders first for a full-nav seat, above Alerts", () => {
    const groups = buildNavGroups("app_manager", "admin", [], []);
    const labelled = groups.filter((g) => g.label);
    expect(labelled[0].label).toBe("Communications");
    expect(labelled[1].label).toBe("Alerts");
  });

  it("renders first for an executive director too", () => {
    const labelled = buildNavGroups("executive_director", "admin", [], []).filter((g) => g.label);
    expect(labelled[0].label).toBe("Communications");
  });

  it("renders first for a tab_access-only seat that holds both groups", () => {
    const labelled = buildNavGroups("compliance_manager", "user", [], ["Communications", "Alerts"])
      .filter((g) => g.label);
    expect(labelled[0].label).toBe("Communications");
    expect(labelled[1].label).toBe("Alerts");
  });

  it("it_department keeps its own hand-built sidebar order (Security first)", () => {
    // That branch returns a literal array and never consults GROUP_ORDER, so
    // this move does not touch it. Pinned so the difference stays deliberate.
    const groups = buildNavGroups("it_department", "user", [], []);
    expect(groups[0].label).toBe("Security");
    expect(groups[1].label).toBe("Communications");
  });
});
