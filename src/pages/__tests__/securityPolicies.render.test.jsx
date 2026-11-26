// The Policies page must show nothing and fetch nothing for a seat outside the
// executive tier, and must show the empty state (not an error) for an executive
// when no policies have been loaded yet. Layout already refuses the route; this
// pins the page's own second line of defence. The real lock is the database
// (see supabase/tests/security_policies/01_rollback_test.sql).
//
// Runs under the `node` environment via renderToString, like
// cashNotDepositedReport.render.test.jsx.
import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

vi.hoisted(() => {
  const win = {
    location: { href: "http://localhost/", search: "", pathname: "/" },
    addEventListener() {}, removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    atob: globalThis.atob, btoa: globalThis.btoa,
  };
  win.self = win; win.top = win;
  globalThis.window = win;
  globalThis.document = { addEventListener() {}, removeEventListener() {}, querySelector: () => null, createElement: () => ({ style: {} }) };
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
});

const state = vi.hoisted(() => ({ role: null, queries: [], rows: [], access: null }));

vi.mock("@/lib/app-params", () => ({ appParams: { appId: "test", token: null, functionsVersion: null, appBaseUrl: "" } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ functionalRole: state.role, user: { id: "u-test" } }) }));
vi.mock("@/lib/securityPoliciesApi", () => ({
  listPolicies: vi.fn(), getPolicy: vi.fn(), listVersions: vi.fn(), savePolicy: vi.fn(), getPolicyAccess: vi.fn(),
}));
vi.mock("@tanstack/react-query", async (orig) => {
  const actual = await orig();
  return {
    ...actual,
    useQueryClient: () => ({ invalidateQueries() {} }),
    useQuery: (opts) => {
      state.queries.push(opts);
      if (opts.enabled === false) return { data: undefined, isLoading: false };
      if (opts.queryKey.includes("access")) return { data: state.access, isLoading: false };
      return { data: state.rows, isLoading: false };
    },
  };
});

const { default: SecurityPolicies } = await import("@/pages/SecurityPolicies");
const render = () => renderToString(<MemoryRouter><SecurityPolicies /></MemoryRouter>);

beforeEach(() => { state.queries = []; state.rows = []; state.access = null; });

const MARK = { executive: true, editor: false, visible: 1 };
const EDITOR = { executive: true, editor: true, visible: 3 };

describe("seats outside the executive tier", () => {
  for (const role of ["office_manager", "accounting_manager", "resident_services_coordinator", "compliance_manager",
    "placement_agent", "home_director", "caregiver", "it_department", null]) {
    it(`${String(role)}: no policy content and NO request is made`, () => {
      state.role = role;
      state.access = EDITOR; // even if something were returned, it is never asked for
      const html = render();
      expect(html).toContain("You do not have access");
      expect(html).not.toContain("Version history");
      expect(state.queries.length).toBeGreaterThan(0);
      for (const q of state.queries) expect(q.enabled).toBe(false);
    });
  }
});

describe("an executive seat that can see no document (e.g. Mark or Javier with only technical documents)", () => {
  for (const role of ["executive_director", "app_manager"]) {
    it(`${role}: no screen, and the list is never requested`, () => {
      state.role = role;
      state.access = { executive: true, editor: false, visible: 0 };
      const html = render();
      expect(html).toContain("You do not have access");
      expect(html).not.toContain("No policies have been added yet.");
      const list = state.queries.filter((q) => !q.queryKey.includes("access"));
      for (const q of list) expect(q.enabled).toBe(false);
    });
  }
});

describe("a front-end executive (Mark, Javier): generic documents only", () => {
  it("sees the list but no visibility column and no edit control", () => {
    state.role = "executive_director";
    state.access = MARK;
    state.rows = [{ id: "p1", slug: "a", title: "Acceptable Use Policy", effective_date: "2026-11-01", version: 3, updated_at: "2026-11-20T18:00:00Z", visibility: "executives" }];
    const html = render();
    for (const s of ["Acceptable Use Policy", "Nov 1, 2026", "Nov 20, 2026", "Effective date", "Last updated"]) expect(html).toContain(s);
    expect(html).not.toContain("Seen by");
    expect(html).not.toContain("Restricted");
    expect(html).not.toContain("Troy");
  });
});

describe("editors (Troy, Nina)", () => {
  for (const role of ["executive_director", "app_manager"]) {
    it(`${role}: empty state when nothing is loaded yet`, () => {
      state.role = role;
      state.access = { executive: true, editor: true, visible: 0 };
      expect(render()).toContain("No policies have been added yet.");
    });
    it(`${role}: sees who can see each document`, () => {
      state.role = role;
      state.access = EDITOR;
      state.rows = [
        { id: "p1", slug: "a", title: "Acceptable Use Policy", effective_date: "2026-11-01", version: 3, updated_at: "2026-11-20T18:00:00Z", visibility: "executives" },
        { id: "p2", slug: "b", title: "GitHub Access Policy", effective_date: "2026-11-01", version: 1, updated_at: "2026-11-20T18:00:00Z", visibility: "technical" },
      ];
      const html = render();
      expect(html).toContain("Seen by");
      expect(html).toContain("All executives");
      expect(html).toContain("Restricted");
      // The screen never prints a person's name for who can see a document.
      expect(html).not.toContain("Troy");
    });
  }
});
