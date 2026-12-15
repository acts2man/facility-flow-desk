import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  canAccess, canViewAdminCertificates, isAdminCertPath, ADMIN_CERT_ROLES, ADMIN_CERT_PATH, FACILITY_LICENSING_ROLES,
} from "@/lib/permissions";
import { buildNavGroups, ALL_NAV_ITEMS } from "@/lib/navConfig";
import { TAB_CHILDREN, getChildren } from "@/lib/tabAccessConfig";
import { SEARCHABLE_PAGES } from "@/lib/searchablePages";

const root = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

// Administrator Certificates: the route gate and the sidebar item. Database twin: public.is_admin_cert_access().
const FIVE = ["executive_director", "app_manager", "home_director", "compliance_manager", "office_manager"];
const NOT_FIVE = [
  "caregiver", "care_home_staff", "care_home_admin", "home_admin", "accounting_manager", "placement_agent",
  "resident_services_coordinator", "it_department", "home_overseer",
];
const ALL_TOKENS = [
  "Workforce", "Facilities", "Residents", "Reports", "Setup", "System", "Executive", "Compliance", "Documents", "Billing",
  ...TAB_CHILDREN.Workforce.map((c) => `Workforce:${c.key}`),
];

describe("route gate: the five seats, by primary functional role", () => {
  it("opens for each of the five, redirects-away (false) for every other role", () => {
    for (const r of FIVE) expect(canAccess(r, "user", ADMIN_CERT_PATH), r).toBe(true);
    for (const r of NOT_FIVE) expect(canAccess(r, "user", ADMIN_CERT_PATH), r).toBe(false);
  });

  it("home_director is opened explicitly even though it reaches only PART of Workforce", () => {
    expect(canAccess("home_director", "user", "/staff")).toBe(false);          // not the Staff Directory
    expect(canAccess("home_director", "user", "/timesheets")).toBe(false);     // nor Timesheets
    expect(canAccess("home_director", "user", "/training-dashboard")).toBe(true); // the part it does reach
    expect(canAccess("home_director", "user", ADMIN_CERT_PATH)).toBe(true);
  });

  it("nothing widens it: not tab grants, not additional roles, not platform admin, not View-as shapes", () => {
    for (const r of NOT_FIVE) {
      expect(canAccess(r, "admin", ADMIN_CERT_PATH, [], ALL_TOKENS), `${r} + every tab token`).toBe(false);
      expect(canAccess(r, "user", ADMIN_CERT_PATH, FIVE, []), `${r} + five additional roles`).toBe(false);
    }
    expect(canAccess(null, "admin", ADMIN_CERT_PATH)).toBe(false);   // platform admin with no functional role
    expect(canAccess(null, "admin", ADMIN_CERT_PATH, FIVE, ALL_TOKENS)).toBe(false);
    expect(canAccess(null, "user", ADMIN_CERT_PATH)).toBe(false);
    expect(canAccess(undefined, "user", ADMIN_CERT_PATH)).toBe(false);
    expect(canAccess("care_home_director", "user", ADMIN_CERT_PATH)).toBe(false); // un-normalized alias; AuthContext normalizes before this
  });

  it("a five-seat role keeps the route whatever tab grants it holds or lacks (grants neither open nor close it)", () => {
    for (const r of FIVE) {
      expect(canAccess(r, "user", ADMIN_CERT_PATH, [], []), r).toBe(true);
      expect(canAccess(r, "user", ADMIN_CERT_PATH, [], ["Documents"]), r).toBe(true);
    }
  });

  it("matches the path the way the router does (case, trailing slash) so a typed URL cannot slip past", () => {
    for (const p of ["/administrator-certificates", "/Administrator-Certificates", "/administrator-certificates/", "/ADMINISTRATOR-CERTIFICATES//"]) {
      expect(isAdminCertPath(p), p).toBe(true);
      expect(canAccess("caregiver", "user", p, [], ALL_TOKENS), p).toBe(false);
      expect(canAccess("accounting_manager", "user", p), p).toBe(false);
      expect(canAccess("office_manager", "user", p), p).toBe(true);
    }
    expect(isAdminCertPath("/administrator-certificates/extra")).toBe(false);
    expect(isAdminCertPath("/administrator")).toBe(false);
  });

  it("canViewAdminCertificates is the same list", () => {
    for (const r of FIVE) expect(canViewAdminCertificates(r)).toBe(true);
    for (const r of [...NOT_FIVE, null, undefined, ""]) expect(canViewAdminCertificates(r)).toBe(false);
    expect([...ADMIN_CERT_ROLES].sort()).toEqual([...FIVE].sort());
  });

  it("does not change what any existing page allows (spot check of paths in the same group)", () => {
    expect(canAccess("caregiver", "user", "/staff", [], ["Workforce"])).toBe(true); // a Workforce grant still opens its own children
    expect(canAccess("caregiver", "user", ADMIN_CERT_PATH, [], ["Workforce"])).toBe(false);
  });
});

describe("sidebar: a Workforce item shown to exactly the five seats", () => {
  const item = ALL_NAV_ITEMS.find((i) => i.path === ADMIN_CERT_PATH);
  const flat = (groups) => groups.flatMap((g) => g.items.map((i) => ({ group: g.label, ...i })));
  const has = (role, tabs = [], additional = [], platform = "user") =>
    flat(buildNavGroups(role, platform, additional, tabs)).filter((i) => i.path === ADMIN_CERT_PATH);

  it("is defined once, in the Workforce group", () => {
    expect(ALL_NAV_ITEMS.filter((i) => i.path === ADMIN_CERT_PATH)).toHaveLength(1);
    expect(item.group).toBe("Workforce");
    expect(item.label).toBe("Administrator Certificates");
  });

  it("each of the five sees it under Workforce, whatever tab grants they hold", () => {
    for (const r of FIVE) {
      for (const tabs of [[], ["Documents"], ["Workforce"], ["Workforce:scheduling"]]) {
        const found = has(r, tabs);
        expect(found, `${r} ${tabs}`).toHaveLength(1);
        expect(found[0].group).toBe("Workforce");
      }
    }
  });

  it("nobody else sees it, even with the whole Workforce group granted or platform admin", () => {
    for (const r of NOT_FIVE) {
      expect(has(r), r).toHaveLength(0);
      expect(has(r, ALL_TOKENS, FIVE, "admin"), `${r} with every token`).toHaveLength(0);
    }
    expect(has(null, [], [], "admin")).toHaveLength(0);
    expect(has(null, ALL_TOKENS, [], "user")).toHaveLength(0);
  });

  it("a home_director's Workforce group is its own items plus this one, not the whole group", () => {
    const labels = flat(buildNavGroups("home_director", "user", [], [])).filter((i) => i.group === "Workforce").map((i) => i.label);
    expect(labels).toContain("Administrator Certificates");
    expect(labels).not.toContain("Staff Directory");
    expect(labels).not.toContain("Timesheets");
  });

  it("every nav item the sidebar shows is one the route gate opens for that seat", () => {
    for (const r of [...FIVE, ...NOT_FIVE]) {
      for (const g of buildNavGroups(r, "user", [], [])) {
        for (const i of g.items) expect(canAccess(r, "user", i.path.split("?")[0], [], []), `${r} ${i.path}`).toBe(true);
      }
    }
  });
});

describe("the three places that decide Workforce access", () => {
  it("tabAccessConfig: NOT a grantable child (it is role-locked like Payroll), so no grant can open it", () => {
    const paths = getChildren("Workforce").flatMap((c) => c.paths);
    expect(paths).not.toContain(ADMIN_CERT_PATH);
    expect(JSON.stringify(TAB_CHILDREN)).not.toContain("administrator-certificates");
  });
  it("navConfig: the hard role filter runs in buildNavGroups", () => {
    const src = read("src/lib/navConfig.js");
    expect(src).toMatch(/item\.path === ADMIN_CERT_PATH\) return canViewAdminCertificates\(functionalRole\)/);
  });
  it("permissions: the route gate resolves the path from the role before any tab grant or allow-list is read", () => {
    const src = read("src/lib/permissions.js");
    const body = src.slice(src.indexOf("export function canAccess("));
    const gate = body.indexOf("if (isAdminCertPath(path)) return canViewAdminCertificates(functionalRole);");
    expect(gate).toBeGreaterThan(0);
    expect(gate).toBeLessThan(body.indexOf('if (path === "/team-hub"'));
    expect(gate).toBeLessThan(body.indexOf("// Check tab_access grants"));
    expect(gate).toBeLessThan(body.indexOf('if (functionalRole === "app_manager") return true;'));
    expect(gate).toBeLessThan(body.indexOf("ROLE_NAV_ACCESS[role]"));
  });
});

describe("the page, route and search entry", () => {
  it("the route is registered once and the page redirects a seat that gets there anyway", () => {
    const routes = read("src/AuthenticatedRoutes.jsx");
    expect(routes.match(/path="\/administrator-certificates"/g)).toHaveLength(1);
    const page = read("src/pages/AdministratorCertificates.jsx");
    expect(page).toMatch(/if \(!allowed\) return <Navigate to="\/" replace \/>/);
    expect(page).toMatch(/useAdminCertData\(allowed\)/); // no request is made for a seat the database would refuse
  });
  it("global search lists it, and search filters by canAccess", () => {
    const entry = SEARCHABLE_PAGES.find((p) => p.path === ADMIN_CERT_PATH);
    expect(entry?.section).toBe("Workforce");
    for (const r of NOT_FIVE) expect(canAccess(r, "user", entry.path, [], [])).toBe(false);
  });
});

describe("matches the database gate (migration text)", () => {
  const sql = read("supabase/migrations/20261212153500_admin_certificates_tables.sql").replace(/--.*$/gm, "");
  const fn = sql.match(/create or replace function public\.is_admin_cert_access\(\)[\s\S]*?\$\$;/i)[0];
  const sqlRoles = [...fn.match(/fa\.assigned_role in \(([\s\S]*?)\)/)[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();

  it("the client list is exactly the SQL list", () => {
    expect([...ADMIN_CERT_ROLES].sort()).toEqual(sqlRoles);
  });
  it("is a separate list from facility licensing (same five today, but neither moves with the other)", () => {
    expect([...FACILITY_LICENSING_ROLES].sort()).toEqual([...ADMIN_CERT_ROLES].sort());
    expect(ADMIN_CERT_ROLES).not.toBe(FACILITY_LICENSING_ROLES);
  });
});
