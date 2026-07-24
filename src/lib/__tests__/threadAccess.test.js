import { describe, it, expect } from "vitest";
import {
  isSupervisorAccess,
  filterThreadsByAccess,
  getWorkforceInboxScope,
  canSeeWorkforceInboxes,
  WORKFORCE_ALL_LLCS,
  WORKFORCE_DEPARTMENT_KEY,
} from "@/lib/threadAccess";

// Thread fixtures spanning the inbox classes.
const workforceThreadA = { id: "wf1", inbox_type: "team", department_key: "workforce", department_inbox_id: "LLC-0002" };
const workforceThreadB = { id: "wf2", inbox_type: "team", department_key: "workforce", department_inbox_id: "LLC-0008" };
const billingThread    = { id: "b1",  inbox_type: "team", department_key: "billing",   department_inbox_id: null };
const placementThread  = { id: "p1",  inbox_type: "team", department_key: "placement", department_inbox_id: null };
const personalMine     = { id: "pm1", inbox_type: "personal", assigned_to: "u1" };
const personalOther    = { id: "po1", inbox_type: "personal", assigned_to: "u2" };
const ALL = [workforceThreadA, workforceThreadB, billingThread, placementThread, personalMine, personalOther];

const homeDirector       = { user: { id: "u1", email: "una@example.com", role: "user", departments: [] }, role: "home_director" };
const complianceManager  = { user: { id: "u1", email: "julie@example.com", role: "user", departments: [] }, role: "compliance_manager" };
const executiveDirector  = { user: { id: "u1", email: "ed@example.com", role: "user", departments: [] }, role: "executive_director" };
const caregiver          = { user: { id: "u1", email: "cg@example.com", role: "user", departments: [] }, role: "caregiver" };
const billingUser        = { user: { id: "u1", email: "bill@example.com", role: "user", departments: ["billing"] }, role: "accounting_manager" };

const ids = (threads) => threads.map((t) => t.id).sort();

describe("getWorkforceInboxScope — LLC/workforce inbox grant", () => {
  it("grants ALL LLCs to home_director and compliance_manager", () => {
    expect(getWorkforceInboxScope("home_director")).toBe(WORKFORCE_ALL_LLCS);
    expect(getWorkforceInboxScope("compliance_manager")).toBe(WORKFORCE_ALL_LLCS);
  });

  it("grants nothing (null) to other roles — they fall back to department membership", () => {
    expect(getWorkforceInboxScope("executive_director")).toBe(null); // supervisor, handled elsewhere
    expect(getWorkforceInboxScope("accounting_manager")).toBe(null);
    expect(getWorkforceInboxScope("caregiver")).toBe(null);
    expect(getWorkforceInboxScope(null)).toBe(null);
  });
});

describe("canSeeWorkforceInboxes — surfacing the LLC inbox list", () => {
  it("true for the workforce-inbox roles", () => {
    expect(canSeeWorkforceInboxes("home_director", "user", homeDirector.user)).toBe(true);
    expect(canSeeWorkforceInboxes("compliance_manager", "user", complianceManager.user)).toBe(true);
  });
  it("true for supervisors (they see everything)", () => {
    expect(canSeeWorkforceInboxes("executive_director", "user", executiveDirector.user)).toBe(true);
    expect(canSeeWorkforceInboxes(null, "admin", { role: "admin" })).toBe(true);
  });
  it("true for a user whose departments include 'workforce'", () => {
    expect(canSeeWorkforceInboxes("accounting_manager", "user", { departments: ["workforce"] })).toBe(true);
  });
  it("false for a plain department user and a caregiver", () => {
    expect(canSeeWorkforceInboxes("accounting_manager", "user", billingUser.user)).toBe(false);
    expect(canSeeWorkforceInboxes("caregiver", "user", caregiver.user)).toBe(false);
  });
});

describe("filterThreadsByAccess — workforce/LLC visibility, no leak of other departments", () => {
  it("home_director sees ALL workforce/LLC team threads + their own personal, but NOT billing/placement", () => {
    const visible = filterThreadsByAccess(ALL, homeDirector.user, homeDirector.role);
    expect(ids(visible)).toEqual(["pm1", "wf1", "wf2"]);
    // Explicit: no billing, no placement, not another user's personal.
    expect(visible.map((t) => t.id)).not.toContain("b1");
    expect(visible.map((t) => t.id)).not.toContain("p1");
    expect(visible.map((t) => t.id)).not.toContain("po1");
  });

  it("compliance_manager (Team Lead) sees ALL workforce/LLC team threads, NOT billing/placement", () => {
    const visible = filterThreadsByAccess(ALL, complianceManager.user, complianceManager.role);
    expect(ids(visible)).toEqual(["pm1", "wf1", "wf2"]);
    expect(visible.map((t) => t.id)).not.toContain("b1");
    expect(visible.map((t) => t.id)).not.toContain("p1");
  });

  it("executive_director (supervisor) is UNCHANGED — still sees everything", () => {
    const visible = filterThreadsByAccess(ALL, executiveDirector.user, executiveDirector.role);
    expect(ids(visible)).toEqual(ALL.map((t) => t.id).sort());
  });

  it("caregiver is UNCHANGED — no team access, only their own personal", () => {
    const visible = filterThreadsByAccess(ALL, caregiver.user, caregiver.role);
    expect(ids(visible)).toEqual(["pm1"]); // caregiver id u1 matches personalMine.assigned_to
  });

  it("a billing-department user still sees billing but NOT the workforce/LLC inboxes", () => {
    const visible = filterThreadsByAccess(ALL, billingUser.user, billingUser.role);
    expect(visible.map((t) => t.id)).toContain("b1");
    expect(visible.map((t) => t.id)).not.toContain("wf1");
    expect(visible.map((t) => t.id)).not.toContain("wf2");
    expect(visible.map((t) => t.id)).not.toContain("p1"); // not placement either
  });
});

describe("isSupervisorAccess — unchanged supervisor set (compliance_manager is NOT a supervisor)", () => {
  it("keeps the supervisor set (exec/app_manager/admin), excludes compliance_manager and home_director", () => {
    expect(isSupervisorAccess("executive_director", "user")).toBe(true);
    expect(isSupervisorAccess("app_manager", "user")).toBe(true);
    expect(isSupervisorAccess(null, "admin")).toBe(true);
    expect(isSupervisorAccess("compliance_manager", "user")).toBe(false);
    expect(isSupervisorAccess("home_director", "user")).toBe(false);
  });
});

describe("WORKFORCE_DEPARTMENT_KEY constant", () => {
  it("is 'workforce'", () => {
    expect(WORKFORCE_DEPARTMENT_KEY).toBe("workforce");
  });
});
