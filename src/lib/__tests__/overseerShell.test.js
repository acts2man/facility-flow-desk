import { describe, it, expect, vi } from "vitest";
import {
  ROLE_LABELS, FACILITY_SCOPED_ROLES, BILLING_TAB_HIDDEN_ROLES, NOTE_TYPE_MATRIX, ROLE_NAV_ACCESS,
  canUseOverseerPortal, isOverseerLeadershipRole, canAccessNoteType, canSeeResidentBillingTab, roleDisplayName, canAccess,
} from "@/lib/permissions";
import {
  canSeeOverseerTabs, decideCareHomeAccess, visibleCareHomeTabIds, holdingMessage, portalOpensText,
  canActOnRepairs, canSeeRepairQueue, canSeeMaintenanceSettings, OVERSEER_EXISTING_TAB_IDS, OVERSEER_HIDDEN_TAB_IDS, overseerHomeLinks,
  OVERSEER_RESIDENT_DATA_TAB_IDS,
} from "@/lib/overseerAccess";
import { buildNavGroups } from "@/lib/navConfig";
import { MY_HOMES_ROLES, canSeeMyHomes, showPracticeHome, shouldShowMyHomes, isPracticeHomeActive } from "@/lib/myHomesNav";

// The care-home page's tab list as it stood before the overseer work (byte for byte).
const TODAY_TABS = [
  "overview", "residents", "staff", "schedule", "daily-ops", "incidents", "photos", "timecards", "operations",
  "facility-info", "todo", "maintenance", "appointments", "walkthrough", "licensing", "visits", "training", "meals",
  "staff-association", "blank-forms", "checklist", "reports", "documents", "settings", "compliance-docs", "home-setup", "supplies",
];
const WITH_NEW = [TODAY_TABS[0], "overseer-today", "overseer-walkthrough", ...TODAY_TABS.slice(1)];

const HOME = { facility_id: "f-1", home_number: "6", name: "Home Six" };
const overseer = (extra = {}) => ({
  ok: true, is_overseer: true, is_leadership: false, is_maintenance_member: false, portal_open: true,
  portal_opens_on: "2026-12-07", holding_message: "Your portal opens Monday Dec 7.", practice_access: true,
  homes: [HOME], ...extra,
});
const none = { ok: true, is_overseer: false, is_leadership: false, is_maintenance_member: false, homes: [] };

describe("role registration", () => {
  it("registers home_overseer everywhere it must", () => {
    expect(ROLE_LABELS.home_overseer).toBe("Administrator Overseer");
    expect(roleDisplayName("home_overseer")).toBe("Administrator Overseer");
    expect(FACILITY_SCOPED_ROLES.has("home_overseer")).toBe(true);
    // The pinned list stays exactly placement_agent; the overseer is hidden by its own rule.
    expect(BILLING_TAB_HIDDEN_ROLES).toEqual(["placement_agent"]);
    expect(canSeeResidentBillingTab("home_overseer")).toBe(false);
    expect(canSeeResidentBillingTab("home_admin")).toBe(true);
    expect(ROLE_NAV_ACCESS.home_overseer).toEqual(["/", "/care-home", "/residents", "/residents/:id", "/residents/:id/face-sheet", "/scheduling", "/documents", "/my-calendar"]);
    expect(canUseOverseerPortal("home_overseer")).toBe(true);
    expect(canUseOverseerPortal("home_admin")).toBe(false);
  });
  it("allows only the care note type", () => {
    expect(NOTE_TYPE_MATRIX.home_overseer).toEqual(["care"]);
    expect(canAccessNoteType("home_overseer", "care")).toBe(true);
    for (const t of ["administrative", "clinical", "billing", "financial"]) {
      expect(canAccessNoteType("home_overseer", t)).toBe(false);
    }
  });
  it("leadership = executive_director, app_manager, home_director, compliance_manager", () => {
    for (const r of ["executive_director", "app_manager", "home_director", "compliance_manager"]) expect(isOverseerLeadershipRole(r)).toBe(true);
    for (const r of ["home_admin", "home_overseer", "caregiver", "office_manager", null]) expect(isOverseerLeadershipRole(r)).toBe(false);
  });
  it("opens only the dashboard and the care-home page", () => {
    expect(canAccess("home_overseer", "user", "/", [])).toBe(true);
    expect(canAccess("home_overseer", "user", "/care-home", [])).toBe(true);
    expect(canAccess("home_overseer", "user", "/billing-profiles", [])).toBe(false);
  });
});

describe("canSeeOverseerTabs", () => {
  it("is true for overseer, leadership and maintenance members only", () => {
    expect(canSeeOverseerTabs(overseer())).toBe(true);
    expect(canSeeOverseerTabs({ ...none, is_leadership: true })).toBe(true);
    expect(canSeeOverseerTabs({ ...none, is_maintenance_member: true })).toBe(true);
    expect(canSeeOverseerTabs(none)).toBe(false);
    expect(canSeeOverseerTabs(null)).toBe(false);
  });
});

describe("decideCareHomeAccess (the page guard)", () => {
  it("lets the overseer open her own home", () => {
    const d = decideCareHomeAccess({ role: "home_overseer", access: overseer(), requestedFacilityId: "f-1" });
    expect(d).toMatchObject({ restricted: true, allowed: true, practice: false });
  });
  it("refuses a home that is not hers, and an unknown home", () => {
    expect(decideCareHomeAccess({ role: "home_overseer", access: overseer(), requestedFacilityId: "f-2" })).toMatchObject({ allowed: false, reason: "not_assigned" });
    expect(decideCareHomeAccess({ role: "home_overseer", access: overseer(), requestedFacilityId: null })).toMatchObject({ allowed: false });
  });
  it("allows practice only with practice_access", () => {
    expect(decideCareHomeAccess({ role: "home_overseer", access: overseer(), practice: true })).toMatchObject({ allowed: true, practice: true });
    expect(decideCareHomeAccess({ role: "home_overseer", access: overseer({ practice_access: false }), practice: true })).toMatchObject({ allowed: false, reason: "no_practice_access" });
    expect(decideCareHomeAccess({ role: "home_overseer", access: null, practice: true })).toMatchObject({ allowed: false });
  });
  it("refuses everything when the RPC is not available, and waits while loading", () => {
    expect(decideCareHomeAccess({ role: "home_overseer", access: null, requestedFacilityId: "f-1" })).toMatchObject({ allowed: false, reason: "not_available" });
    expect(decideCareHomeAccess({ role: "home_overseer", access: null, accessLoading: true, requestedFacilityId: "f-1" })).toMatchObject({ allowed: false, loading: true });
  });
  it("never restricts any other role", () => {
    for (const role of ["home_admin", "home_director", "executive_director", "caregiver", "compliance_manager", null]) {
      const d = decideCareHomeAccess({ role, access: null, requestedFacilityId: "f-9", practice: true });
      expect(d).toMatchObject({ restricted: false, allowed: true, practice: false });
    }
  });
});

describe("visibleCareHomeTabIds", () => {
  it("overseer on a real home, resident pages OPEN: exactly the allow-list plus the two new tabs, in page order, nothing hidden", () => {
    const ids = visibleCareHomeTabIds({ role: "home_overseer", access: overseer({ resident_pages_open: true }), allTabIds: WITH_NEW });
    expect(ids).toEqual([
      "overview", "overseer-today", "overseer-walkthrough", "residents", "staff", "schedule", "daily-ops", "photos", "todo", "maintenance",
      "appointments", "visits", "training", "meals", "blank-forms", "checklist", "reports", "compliance-docs", "home-setup", "supplies",
    ]);
  });
  it("overseer on a real home, resident pages CLOSED (the shipped default, a missing flag, or no access answer): Residents and Appointments are hidden, nothing else changes", () => {
    const open = visibleCareHomeTabIds({ role: "home_overseer", access: overseer({ resident_pages_open: true }), allTabIds: WITH_NEW });
    const expected = open.filter((id) => id !== "residents" && id !== "appointments" && id !== "compliance-docs");
    for (const access of [overseer({ resident_pages_open: false }), overseer(), overseer({ resident_pages_open: "true" })]) {
      const ids = visibleCareHomeTabIds({ role: "home_overseer", access, allTabIds: WITH_NEW });
      expect(ids).toEqual(expected);
      expect(ids).not.toContain("residents");
      expect(ids).not.toContain("appointments");
    }
    expect(OVERSEER_RESIDENT_DATA_TAB_IDS).toEqual(["residents", "appointments", "compliance-docs"]);
  });
  it("closed resident pages: the first tab is still Overview, and a bookmarked ?tab=residents falls back to it", () => {
    const ids = visibleCareHomeTabIds({ role: "home_overseer", access: overseer({ resident_pages_open: false }), allTabIds: WITH_NEW });
    expect(ids[0]).toBe("overview");
    const activeTab = "residents";
    expect(ids.includes(activeTab) ? activeTab : ids[0]).toBe("overview");
  });
  it("no other role's tab list depends on resident_pages_open", () => {
    for (const role of ["executive_director", "home_director", "home_admin", "caregiver", null]) {
      for (const flag of [true, false, undefined]) {
        const a = visibleCareHomeTabIds({ role, access: { ...none, is_leadership: true, resident_pages_open: flag }, allTabIds: WITH_NEW });
        const b = visibleCareHomeTabIds({ role, access: { ...none, is_leadership: true }, allTabIds: WITH_NEW });
        expect(a).toEqual(b);
        expect(a).toContain("residents");
        expect(a).toContain("appointments");
      }
    }
  });
  it("a hidden tab id can never appear for her, and a brand-new tab id is hidden by default", () => {
    const ids = visibleCareHomeTabIds({ role: "home_overseer", access: overseer(), allTabIds: [...WITH_NEW, "brand-new-tab"] });
    for (const hidden of OVERSEER_HIDDEN_TAB_IDS) expect(ids).not.toContain(hidden);
    expect(ids).not.toContain("brand-new-tab");
    for (const hidden of OVERSEER_HIDDEN_TAB_IDS) expect(OVERSEER_EXISTING_TAB_IDS).not.toContain(hidden);
    expect(OVERSEER_HIDDEN_TAB_IDS).toEqual(expect.arrayContaining(["timecards", "operations", "facility-info", "licensing", "staff-association", "documents", "settings", "incidents"]));
    expect(OVERSEER_EXISTING_TAB_IDS).toContain("maintenance");
  });
  it("every allow-listed id is a real care-home tab", () => {
    for (const id of OVERSEER_EXISTING_TAB_IDS) expect(TODAY_TABS).toContain(id);
  });
  it("overseer on the practice home: only the two overseer tabs", () => {
    expect(visibleCareHomeTabIds({ role: "home_overseer", access: overseer(), practice: true, allTabIds: WITH_NEW }))
      .toEqual(["overseer-today", "overseer-walkthrough"]);
  });
  it("leadership and maintenance members gain the two tabs and lose nothing", () => {
    for (const access of [{ ...none, is_leadership: true }, { ...none, is_maintenance_member: true }]) {
      const ids = visibleCareHomeTabIds({ role: "executive_director", access, allTabIds: WITH_NEW });
      expect(ids).toEqual(WITH_NEW);
      for (const t of TODAY_TABS) expect(ids).toContain(t);
      expect(ids).toContain("walkthrough");
    }
  });
  it("any other role's tab list is byte-identical to today's", () => {
    for (const role of ["home_admin", "home_director", "caregiver", "accounting_manager", "placement_agent", null]) {
      for (const access of [null, none]) {
        expect(visibleCareHomeTabIds({ role, access, allTabIds: WITH_NEW })).toEqual(TODAY_TABS);
      }
    }
  });
});

describe("My Homes + practice entry", () => {
  it("adds home_overseer to the My Homes roles and keeps the old ones", () => {
    expect([...MY_HOMES_ROLES].sort()).toEqual(["compliance_manager", "home_admin", "home_director", "home_overseer"]);
    expect(canSeeMyHomes("home_overseer")).toBe(true);
  });
  it("shows Practice Home only to an overseer with practice_access", () => {
    expect(showPracticeHome("home_overseer", overseer())).toBe(true);
    expect(showPracticeHome("home_overseer", overseer({ practice_access: false }))).toBe(false);
    expect(showPracticeHome("home_overseer", null)).toBe(false);
    expect(showPracticeHome("home_director", overseer())).toBe(false);
  });
  it("group visibility: unchanged for old roles, practice-only is enough for the overseer", () => {
    expect(shouldShowMyHomes("home_director", 3, false)).toBe(true);
    expect(shouldShowMyHomes("home_director", 0, false)).toBe(false);
    expect(shouldShowMyHomes("home_director", 0, true)).toBe(false);
    expect(shouldShowMyHomes("home_overseer", 0, true)).toBe(true);
    expect(shouldShowMyHomes("home_overseer", 0, false)).toBe(false);
    expect(shouldShowMyHomes("executive_director", 5, false)).toBe(false);
  });
  it("detects the practice URL", () => {
    expect(isPracticeHomeActive({ pathname: "/care-home", search: "?practice=1" })).toBe(true);
    expect(isPracticeHomeActive({ pathname: "/care-home", search: "?facility_id=x" })).toBe(false);
  });
});

describe("messages and maintenance helpers", () => {
  it("holding message falls back when access is null", () => {
    expect(holdingMessage(null)).toBe("Your portal is not open yet.");
    expect(holdingMessage(overseer())).toBe("Your portal opens Monday Dec 7.");
    expect(portalOpensText(overseer())).toBe("This portal opens on 2026-12-07.");
  });
  it("maintenance panels", () => {
    expect(canSeeRepairQueue({ ...none, is_leadership: true })).toBe(true);
    expect(canActOnRepairs({ ...none, is_leadership: true })).toBe(false);
    expect(canActOnRepairs({ ...none, is_maintenance_member: true })).toBe(true);
    expect(canSeeMaintenanceSettings({ ...none, is_maintenance_member: true })).toBe(false);
    expect(canSeeMaintenanceSettings({ ...none, is_leadership: true })).toBe(true);
    expect(canSeeRepairQueue(overseer())).toBe(false);
  });
});

describe("useOverseerAccess fetch", () => {
  it("resolves to null (never throws) when the RPC errors or is missing", async () => {
    vi.resetModules();
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { message: "function does not exist" } });
    vi.doMock("@/lib/supabaseClient", () => ({ supabase: { rpc } }));
    const { fetchOverseerAccess } = await import("@/hooks/useOverseerAccess");
    expect(await fetchOverseerAccess()).toBeNull();
    expect(rpc).toHaveBeenCalledWith("overseer_portal_my_access");
    rpc.mockRejectedValueOnce(new Error("boom"));
    expect(await fetchOverseerAccess()).toBeNull();
    rpc.mockResolvedValueOnce({ data: overseer(), error: null });
    expect((await fetchOverseerAccess()).is_overseer).toBe(true);
    vi.doUnmock("@/lib/supabaseClient");
  });
});

describe("overseer landing and sidebar", () => {
  it("lists her homes as links to the home page", () => {
    expect(overseerHomeLinks(overseer())).toEqual([{ facility_id: "f-1", label: "#6 Home Six", to: "/care-home?facility_id=f-1" }]);
    expect(overseerHomeLinks(null)).toEqual([]);
  });
  it("sidebar: dashboard shows, Resident Directory follows the route gate, no money or staff pages", () => {
    const paths = buildNavGroups("home_overseer", "user", [], []).flatMap((g) => g.items.map((i) => i.path));
    expect(paths).toContain("/");
    expect(paths.includes("/residents")).toBe(canAccess("home_overseer", "user", "/residents", []));
    for (const p of ["/billing-profiles", "/staff", "/timesheets", "/payout-runs", "/facilities"]) expect(paths).not.toContain(p);
  });
});
