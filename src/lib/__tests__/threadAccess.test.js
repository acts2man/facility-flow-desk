import { describe, it, expect, vi } from "vitest";

// buildSentScopes is pure, but importing sentThreads.js pulls in the Supabase /
// base44 clients (which touch window). Stub them so this suite stays in the
// node environment like the rest of threadAccess.
vi.mock("@/api/base44Client", () => ({ base44: { entities: {} }, default: {} }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: () => ({}) } }));

import {
  isSupervisorAccess,
  filterThreadsByAccess,
  getAccessibleDepartments,
  getWorkforceInboxScope,
  canSeeWorkforceInboxes,
  WORKFORCE_ALL_LLCS,
  WORKFORCE_DEPARTMENT_KEY,
} from "@/lib/threadAccess";
import { buildSentScopes } from "@/lib/sentThreads";

// Thread fixtures spanning the inbox classes. One per standard team inbox plus
// workforce/LLC, admin, and two personal inboxes.
const workforceThreadA = { id: "wf1", inbox_type: "team", department_key: "workforce", department_inbox_id: "LLC-0002" };
const workforceThreadB = { id: "wf2", inbox_type: "team", department_key: "workforce", department_inbox_id: "LLC-0008" };
const billingThread    = { id: "b1",  inbox_type: "team", department_key: "billing",           department_inbox_id: null };
const accountingThread = { id: "a1",  inbox_type: "team", department_key: "accounting",        department_inbox_id: null };
const residentThread   = { id: "r1",  inbox_type: "team", department_key: "resident_services", department_inbox_id: null };
const placementThread  = { id: "p1",  inbox_type: "team", department_key: "placement",         department_inbox_id: null };
const adminThread      = { id: "ad1", inbox_type: "team", department_key: "admin",             department_inbox_id: null };
const itThread         = { id: "it1", inbox_type: "team", department_key: "it_department",     department_inbox_id: null };
const personalMine     = { id: "pm1", inbox_type: "personal", assigned_to: "u1" };
const personalOther    = { id: "po1", inbox_type: "personal", assigned_to: "u2" };
const ALL = [
  workforceThreadA, workforceThreadB, billingThread, accountingThread,
  residentThread, placementThread, adminThread, itThread, personalMine, personalOther,
];

// One profile/role pair per live login role (see the login table in the PR).
const mk = (email, role, departments = [], platformRole = "user") =>
  ({ user: { id: "u1", email, role: platformRole, departments }, role });

const appManager         = mk("troy@example.com",   "app_manager", [], "admin");            // Troy (supervisor)
const executiveDirector  = mk("ed@example.com",     "executive_director", ["admin"], "admin"); // Javier/Nina/Mark (supervisor)
const accountingManager  = mk("acct@example.com",   "accounting_manager", ["accounting", "placement"]); // Desiree
const residentCoord      = mk("rsc@example.com",    "resident_services_coordinator", ["resident_services", "placement", "accounting"]); // Sophia
const officeManager      = mk("om@example.com",     "office_manager", ["resident_services", "accounting"]); // Esther
const placementAgent     = mk("pa@example.com",     "placement_agent", ["placement"]);       // Jose / Mike
const itUser             = mk("it@example.com",     "it_department", ["it_department"]);      // Deondre
const complianceManager  = mk("julie@example.com",  "compliance_manager", []);               // Julie / Pio
const homeDirector       = mk("una@example.com",    "home_director", []);                     // Una
const caregiver          = mk("cg@example.com",     "caregiver", []);                         // Talica

const ids = (threads) => threads.map((t) => t.id).sort();
const set = (arr) => [...arr].sort();

const FOUR = ["accounting", "billing", "placement", "resident_services"];
const FIVE = ["accounting", "admin", "billing", "placement", "resident_services"];

describe("getAccessibleDepartments — role-based team-inbox grants (one row per live login)", () => {
  it("supervisors (executives / platform admin) see all five standard inboxes", () => {
    expect(set(getAccessibleDepartments(appManager.user, appManager.role))).toEqual(FIVE);
    expect(set(getAccessibleDepartments(executiveDirector.user, executiveDirector.role))).toEqual(FIVE);
  });

  it("accounting_manager gets the four non-admin inboxes (never Admin)", () => {
    expect(set(getAccessibleDepartments(accountingManager.user, accountingManager.role))).toEqual(FOUR);
  });

  it("resident_services_coordinator gets the four non-admin inboxes (never Admin)", () => {
    expect(set(getAccessibleDepartments(residentCoord.user, residentCoord.role))).toEqual(FOUR);
  });

  it("office_manager gets all five, Admin included", () => {
    expect(set(getAccessibleDepartments(officeManager.user, officeManager.role))).toEqual(FIVE);
  });

  it("placement_agent sees only Placement (its own department)", () => {
    expect(set(getAccessibleDepartments(placementAgent.user, placementAgent.role))).toEqual(["placement"]);
  });

  it("it_department keeps its own department and gains nothing (no Admin)", () => {
    expect(set(getAccessibleDepartments(itUser.user, itUser.role))).toEqual(["it_department"]);
  });

  it("home_director, compliance_manager and caregiver get no standard inbox", () => {
    expect(getAccessibleDepartments(homeDirector.user, homeDirector.role)).toEqual([]);
    expect(getAccessibleDepartments(complianceManager.user, complianceManager.role)).toEqual([]);
    expect(getAccessibleDepartments(caregiver.user, caregiver.role)).toEqual([]);
  });

  it("no plain department membership can grant Admin — only supervisors + office_manager", () => {
    // A non-office-manager carrying 'admin' in departments is stripped of it.
    const rogue = mk("rogue@example.com", "accounting_manager", ["admin", "billing"]);
    expect(getAccessibleDepartments(rogue.user, rogue.role)).not.toContain("admin");
    expect(getAccessibleDepartments(rogue.user, rogue.role)).toContain("billing");
    // office_manager keeps Admin.
    expect(getAccessibleDepartments(officeManager.user, officeManager.role)).toContain("admin");
  });
});

describe("filterThreadsByAccess — each role sees exactly its inboxes", () => {
  const seen = (fx) => filterThreadsByAccess(ALL, fx.user, fx.role);

  it("supervisor sees everything (unchanged)", () => {
    expect(ids(seen(executiveDirector))).toEqual(ALL.map((t) => t.id).sort());
  });

  it("accounting_manager: billing+accounting+resident_services+placement + own personal; no admin, no other personal", () => {
    expect(ids(seen(accountingManager))).toEqual(["a1", "b1", "p1", "pm1", "r1"]);
  });

  it("resident_services_coordinator: the four + own personal; no admin", () => {
    expect(ids(seen(residentCoord))).toEqual(["a1", "b1", "p1", "pm1", "r1"]);
  });

  it("office_manager: all five team inboxes incl admin + ALL workforce/LLC inboxes + own personal; not another's personal", () => {
    expect(ids(seen(officeManager))).toEqual(["a1", "ad1", "b1", "p1", "pm1", "r1", "wf1", "wf2"]);
  });

  it("placement_agent: only placement + own personal", () => {
    expect(ids(seen(placementAgent))).toEqual(["p1", "pm1"]);
  });

  it("it_department: only it_department team + own personal", () => {
    expect(ids(seen(itUser))).toEqual(["it1", "pm1"]);
  });

  it("home_director: workforce/LLC inboxes + own personal only (no change)", () => {
    expect(ids(seen(homeDirector))).toEqual(["pm1", "wf1", "wf2"]);
  });

  it("compliance_manager: workforce/LLC inboxes + own personal only (no change)", () => {
    expect(ids(seen(complianceManager))).toEqual(["pm1", "wf1", "wf2"]);
  });

  it("caregiver: own personal only (no change)", () => {
    expect(ids(seen(caregiver))).toEqual(["pm1"]);
  });
});

describe("Admin inbox never leaks to anyone but supervisors + office_manager", () => {
  // All / Emails / search / unread counts in the UI are all derived from the
  // thread set returned by filterThreadsByAccess, so proving the admin thread
  // is filtered out proves it cannot appear in any of those views either.
  const NON_ADMIN_VIEWERS = [
    accountingManager, residentCoord, placementAgent, itUser,
    homeDirector, complianceManager, caregiver,
  ];

  it("filterThreadsByAccess drops the admin thread for every non-privileged role", () => {
    for (const fx of NON_ADMIN_VIEWERS) {
      const visible = filterThreadsByAccess(ALL, fx.user, fx.role).map((t) => t.id);
      expect(visible, `${fx.role} must not see admin thread`).not.toContain("ad1");
    }
  });

  it("supervisor and office_manager DO see the admin thread", () => {
    expect(filterThreadsByAccess(ALL, executiveDirector.user, executiveDirector.role).map((t) => t.id)).toContain("ad1");
    expect(filterThreadsByAccess(ALL, officeManager.user, officeManager.role).map((t) => t.id)).toContain("ad1");
  });

  it("Sent scopes never query the admin department for non-privileged roles", () => {
    for (const fx of NON_ADMIN_VIEWERS) {
      const userDepartments = getAccessibleDepartments(fx.user, fx.role);
      const scopes = buildSentScopes({ isSupervisor: false, user: fx.user, userDepartments });
      const teamKeys = scopes
        .filter((s) => s.key === "team")
        .flatMap((s) => s.params.p_department_keys || []);
      expect(teamKeys, `${fx.role} Sent must not query admin`).not.toContain("admin");
    }
  });

  it("Sent scopes DO query the admin department for office_manager", () => {
    const userDepartments = getAccessibleDepartments(officeManager.user, officeManager.role);
    const scopes = buildSentScopes({ isSupervisor: false, user: officeManager.user, userDepartments });
    const teamKeys = scopes.filter((s) => s.key === "team").flatMap((s) => s.params.p_department_keys || []);
    expect(teamKeys).toContain("admin");
  });

  it("supervisor Sent scope is the single all-threads scope (admin included)", () => {
    const scopes = buildSentScopes({ isSupervisor: true, user: executiveDirector.user, userDepartments: FIVE });
    expect(scopes).toEqual([{ key: "all", params: {} }]);
  });
});

describe("getWorkforceInboxScope — LLC/workforce inbox grant (unchanged)", () => {
  it("grants ALL LLCs to home_director, compliance_manager and office_manager", () => {
    expect(getWorkforceInboxScope("home_director")).toBe(WORKFORCE_ALL_LLCS);
    expect(getWorkforceInboxScope("compliance_manager")).toBe(WORKFORCE_ALL_LLCS);
    expect(getWorkforceInboxScope("office_manager")).toBe(WORKFORCE_ALL_LLCS);
  });

  it("grants nothing (null) to other roles", () => {
    expect(getWorkforceInboxScope("executive_director")).toBe(null);
    expect(getWorkforceInboxScope("accounting_manager")).toBe(null);
    expect(getWorkforceInboxScope("resident_services_coordinator")).toBe(null);
    expect(getWorkforceInboxScope("caregiver")).toBe(null);
    expect(getWorkforceInboxScope(null)).toBe(null);
  });
});

describe("canSeeWorkforceInboxes — surfacing the LLC inbox list (unchanged)", () => {
  it("true for the workforce-inbox roles (incl. office_manager) and supervisors", () => {
    expect(canSeeWorkforceInboxes("home_director", "user", homeDirector.user)).toBe(true);
    expect(canSeeWorkforceInboxes("compliance_manager", "user", complianceManager.user)).toBe(true);
    expect(canSeeWorkforceInboxes("office_manager", "user", officeManager.user)).toBe(true);
    expect(canSeeWorkforceInboxes("executive_director", "user", executiveDirector.user)).toBe(true);
    expect(canSeeWorkforceInboxes(null, "admin", { role: "admin" })).toBe(true);
  });
  it("true for a user whose departments include 'workforce'", () => {
    expect(canSeeWorkforceInboxes("accounting_manager", "user", { departments: ["workforce"] })).toBe(true);
  });
  it("false for a plain department user and a caregiver", () => {
    expect(canSeeWorkforceInboxes("accounting_manager", "user", accountingManager.user)).toBe(false);
    expect(canSeeWorkforceInboxes("caregiver", "user", caregiver.user)).toBe(false);
  });
});

describe("isSupervisorAccess — unchanged supervisor set", () => {
  it("exec/app_manager/admin are supervisors; office_manager/compliance/home_director are NOT", () => {
    expect(isSupervisorAccess("executive_director", "user")).toBe(true);
    expect(isSupervisorAccess("app_manager", "user")).toBe(true);
    expect(isSupervisorAccess(null, "admin")).toBe(true);
    expect(isSupervisorAccess("office_manager", "user")).toBe(false);
    expect(isSupervisorAccess("compliance_manager", "user")).toBe(false);
    expect(isSupervisorAccess("home_director", "user")).toBe(false);
  });
});

describe("WORKFORCE_DEPARTMENT_KEY constant", () => {
  it("is 'workforce'", () => {
    expect(WORKFORCE_DEPARTMENT_KEY).toBe("workforce");
  });
});
