// @vitest-environment jsdom
// Administrator Overseer (home_overseer) on a phone (below 768px): her own bottom tab bar, her own home screen, and one route
// check (overseerCanOpen) behind every link on them.
//   (a) every tab passes the route check the router guard makes for her (canAccess, as Layout.jsx calls it with the pathname)
//   (b) every link the phone Today screen (and the phone My Homes list) renders passes it, in each state the access RPC can give
//   (c) the tab arrays and home screens of every OTHER role are exactly what they were before this change (pinned below,
//       copied by hand from src/components/mobile/MobileBottomTabBar.jsx and src/pages/MobileHome.jsx before the edit)
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import fs from "node:fs";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  access: { loading: false, access: null },
  today: { ok: true, homes: [], tasks: [] },
}));
vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: () => state.access, default: () => state.access }));
vi.mock("@/lib/overseerPortalApi", () => ({ overseerToday: async () => state.today }));
// The walkthrough form has its own tests; here it only has to not render links of its own.
vi.mock("@/components/overseer/WalkthroughForm", () => ({ default: () => <div data-testid="walkthrough-form" /> }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ functionalRole: "home_overseer", user: { first_name: "Test" } }) }));
vi.mock("@/contexts/MobileDrawerContext", () => ({ useMobileDrawer: () => ({ openDrawer: () => {} }) }));

import { tabsForRole, TAB_SETS, visibleTabs, OVERSEER_TABS_WITH_CALENDAR } from "@/components/mobile/MobileBottomTabBar";
import { pickVariant } from "@/pages/MobileHome";
import MobileOverseerToday from "@/components/mobile/overseer/MobileOverseerToday";
import MobileOverseerMyHomes from "@/components/mobile/overseer/MobileOverseerMyHomes";
import CaregiverHome from "@/components/mobile/home/CaregiverHome";
import AdministratorHome from "@/components/mobile/home/AdministratorHome";
import PlacementHome from "@/components/mobile/home/PlacementHome";
import AccountingHome from "@/components/mobile/home/AccountingHome";
import ExecutiveHome from "@/components/mobile/home/ExecutiveHome";
import { overseerCanOpen, pathOnly, onOverseerList } from "@/lib/overseerRoutes";
import { OVERSEER_ROUTE_ALLOW_LIST } from "@/lib/overseerAccess";
import { canAccess, ROLE_NAV_ACCESS } from "@/lib/permissions";
import { buildNavGroups } from "@/lib/navConfig";

/** The router guard's own question for an overseer (Layout.jsx: canAccess(role, platformRole, location.pathname, ...)). */
const routerAllows = (to) => canAccess("home_overseer", "user", pathOnly(to), [], []);

const OVERSEER_ACCESS_OPEN = {
  ok: true, is_overseer: true, portal_open: true, practice_access: true,
  homes: [{ facility_id: "f-1", name: "Maple", home_number: 12 }, { facility_id: "f-2", name: "Oak" }],
};
const OVERSEER_ACCESS_CLOSED = { ...OVERSEER_ACCESS_OPEN, portal_open: false, holding_message: "Opens Thursday." };
const TODAY_DATA = {
  ok: true,
  homes: [
    { facility_id: "f-1", name: "Maple", home_number: 12, walkthrough: { status: "draft" }, open_tasks: 3, overdue_tasks: 1 },
    { facility_id: "f-2", name: "Oak", walkthrough: { status: "submitted" }, open_tasks: 0, overdue_tasks: 0 },
  ],
  tasks: [{ id: "t-1", title: "Fix the gate", category: "repair", due_date: "2026-12-05", urgent: true }],
};

let root, host;
async function render(el) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(<QueryClientProvider client={qc}><MemoryRouter>{el}</MemoryRouter></QueryClientProvider>);
  });
  // let the Today query resolve and re-render
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}
beforeEach(() => { state.access = { loading: false, access: null }; state.today = { ok: true, homes: [], tasks: [] }; });
afterEach(() => { if (root) act(() => root.unmount()); if (host) host.remove(); root = host = null; });

const hrefs = () => Array.from(host.querySelectorAll("a[href]")).map((a) => a.getAttribute("href"));
const TALL = /min-h-\[(4[4-9]|[5-9]\d)px\]/;

describe("the shared overseer allow-list", () => {
  it("permissions.js uses the shared list as home_overseer's route list (same entries)", () => {
    expect(ROLE_NAV_ACCESS.home_overseer).toEqual([...OVERSEER_ROUTE_ALLOW_LIST]);
  });
  it("is a real check: pages outside her list are refused by both the helper and the router", () => {
    // "/scheduling" left this list on 2026-12-03 (Troy: overseers view the existing board). The second board, the timesheet
    // and payout pages stay refused.
    for (const to of ["/occupancy", "/alerts", "/facilities", "/scheduling/board", "/timesheets", "/payout-preview", "/pending-activations", "/finance-dashboard", "/care-home/x"]) {
      expect(overseerCanOpen(to), to).toBe(false);
      expect(routerAllows(to) && onOverseerList(pathOnly(to)), to).toBe(false);
    }
  });
  it("reads the path the way the router does (no query, no hash)", () => {
    expect(pathOnly("/care-home?facility_id=f-1#top")).toBe("/care-home");
    expect(overseerCanOpen("/care-home?practice=1")).toBe(true);
    expect(overseerCanOpen("/residents/abc")).toBe(true);
    expect(overseerCanOpen("care-home")).toBe(false);
  });
});

describe("(a) the overseer's bottom tabs", () => {
  const tabs = tabsForRole("home_overseer");
  it("are Today, My Homes, Residents, Tasks, More, in that order", () => {
    expect(tabs.map((t) => [t.key, t.label, t.to])).toEqual([
      ["today", "Today", "/"],
      ["my-homes", "My Homes", "/care-home"],
      ["residents", "Residents", "/residents"],
      ["tasks", "Tasks", "/tasks"],
      ["more", "More", "__drawer__"],
    ]);
  });
  it.each(tabs.filter((t) => t.to !== "__drawer__").map((t) => [t.label, t.to]))("%s (%s) passes the router's check and the shared helper", (_label, to) => {
    expect(routerAllows(to)).toBe(true);
    expect(overseerCanOpen(to)).toBe(true);
  });
  it("the drawer she opens with More lists only pages she may open", () => {
    const items = buildNavGroups("home_overseer", "user", [], []).flatMap((g) => g.items || []);
    for (const item of items) expect(overseerCanOpen(item.path), item.path).toBe(true);
  });
});

describe("(a2) her bottom tabs while her calendar is open", () => {
  it("put Calendar where Residents was (Residents stays in More)", () => {
    expect(OVERSEER_TABS_WITH_CALENDAR.map((t) => [t.key, t.label, t.to])).toEqual([
      ["today", "Today", "/"],
      ["my-homes", "My Homes", "/care-home"],
      ["calendar", "Calendar", "/my-calendar"],
      ["tasks", "Tasks", "/tasks"],
      ["more", "More", "__drawer__"],
    ]);
  });
  it.each(OVERSEER_TABS_WITH_CALENDAR.filter((t) => t.to !== "__drawer__").map((t) => [t.label, t.to]))("%s (%s) passes the router's check and the shared helper", (_label, to) => {
    expect(routerAllows(to)).toBe(true);
    expect(overseerCanOpen(to)).toBe(true);
  });
});

describe("(b) every link on the overseer's phone Today screen", () => {
  it("portal open: home cards, Practice Home and All tasks all pass; buttons and links are at least 44px", async () => {
    state.access = { loading: false, access: OVERSEER_ACCESS_OPEN };
    state.today = TODAY_DATA;
    await render(<MobileOverseerToday />);
    const links = hrefs();
    expect(links).toEqual(expect.arrayContaining(["/care-home?facility_id=f-1", "/care-home?facility_id=f-2", "/care-home?practice=1", "/tasks"]));
    for (const to of links) {
      expect(routerAllows(to), to).toBe(true);
      expect(overseerCanOpen(to), to).toBe(true);
    }
    for (const el of host.querySelectorAll("a, button")) expect(el.className, el.textContent).toMatch(TALL);
    expect(host.textContent).toContain("Finish it"); // f-1 is in progress: a started draft says Finish it (2026-12-12)
    expect(host.textContent).toContain("#12 Maple");
  });
  it("portal closed: the holding message and her home links, all passing", async () => {
    state.access = { loading: false, access: OVERSEER_ACCESS_CLOSED };
    await render(<MobileOverseerToday />);
    expect(host.textContent).toContain("Opens Thursday.");
    const links = hrefs();
    expect(links.length).toBe(3);
    for (const to of links) expect(routerAllows(to) && overseerCanOpen(to), to).toBe(true);
    for (const el of host.querySelectorAll("a, button")) expect(el.className).toMatch(TALL);
  });
  it("access unavailable (RPC missing or refused): a holding message and no links", async () => {
    state.access = { loading: false, access: null };
    await render(<MobileOverseerToday />);
    expect(hrefs()).toEqual([]);
  });
  it("the Today call fails: the error, and only the All tasks link", async () => {
    state.access = { loading: false, access: { ...OVERSEER_ACCESS_OPEN, practice_access: false } };
    state.today = { ok: false, error: "Not available yet." };
    await render(<MobileOverseerToday />);
    expect(host.textContent).toContain("Not available yet.");
    expect(hrefs()).toEqual(["/tasks"]);
  });
  it("never renders a link she cannot open, even if the data asked for one", async () => {
    state.access = { loading: false, access: { ...OVERSEER_ACCESS_CLOSED, homes: [{ facility_id: "f-1", name: "Maple" }] } };
    await render(<MobileOverseerToday />);
    for (const to of hrefs()) expect(overseerCanOpen(to)).toBe(true);
  });
});

describe("the overseer's phone My Homes list (/care-home with no home chosen)", () => {
  it("lists her homes and Practice Home, every link passing, every link at least 44px", async () => {
    state.access = { loading: false, access: OVERSEER_ACCESS_OPEN };
    await render(<MobileOverseerMyHomes />);
    expect(hrefs()).toEqual(["/care-home?facility_id=f-1", "/care-home?facility_id=f-2", "/care-home?practice=1"]);
    for (const to of hrefs()) expect(routerAllows(to) && overseerCanOpen(to)).toBe(true);
    for (const el of host.querySelectorAll("a")) expect(el.className).toMatch(TALL);
  });
  it("is wired for home_overseer only; everyone else keeps the plain care-home page", () => {
    const src = fs.readFileSync("src/AuthenticatedRoutes.jsx", "utf8");
    expect(src).toMatch(/path="\/care-home" element=\{actualFunctionalRole === 'home_overseer' \? <OverseerCareHomeRoute \/> : <CareHomeDetail \/>\}/);
  });
});

describe("the overseer's phone home screen", () => {
  it("is the overseer Today screen, with no FAB (the FAB's fallback actions are pages she cannot open)", () => {
    const v = pickVariant("home_overseer");
    expect(v.Component).toBe(MobileOverseerToday);
    expect(v.fabVariant).toBeNull();
  });
});

describe("(c) every other role is unchanged", () => {
  // name of the lucide icon, so a swapped icon is caught too
  const shape = (tabs) => tabs.map((t) => ({ key: t.key, label: t.label, to: t.to, icon: t.icon.displayName || t.icon.name }));
  const CAREGIVER = [
    { key: "home", label: "Home", to: "/?section=overview", icon: "House" },
    { key: "residents", label: "Residents", to: "/?section=residents", icon: "Users" },
    { key: "tasks", label: "Tasks", to: "/?section=todo", icon: "SquareCheckBig" },
    { key: "schedule", label: "Schedule", to: "/?section=schedule", icon: "CalendarDays" },
    { key: "more", label: "More", to: "__drawer__", icon: "Ellipsis" },
  ];
  const HOME = { key: "home", label: "Home", to: "/", icon: "House" };
  const TASKS = { key: "tasks", label: "Tasks", to: "/tasks", icon: "SquareCheckBig" };
  const INBOX = { key: "inbox", label: "Inbox", to: "/communications", icon: "Mail" };
  const RESIDENTS = { key: "residents", label: "Residents", to: "/residents", icon: "Users" };
  const OCCUPANCY = { key: "occupancy", label: "Occupancy", to: "/occupancy", icon: "Bed" };
  const LEADS = { key: "leads", label: "Leads", to: "/pipeline", icon: "Kanban" };
  const COLLECTIONS = { key: "collections", label: "Collections", to: "/finance-collections", icon: "HandCoins" };
  const MORE = { key: "more", label: "More", to: "__drawer__", icon: "Ellipsis" };
  // 2026-12-15 phone redesign: every office seat gets Tasks; the seats that
  // live in email get the Inbox; home_director no longer gets the Accounting set.
  const ADMINISTRATOR = [HOME, RESIDENTS, TASKS, OCCUPANCY, MORE];
  const PLACEMENT = [HOME, LEADS, INBOX, TASKS, MORE];
  const RESIDENT_SERVICES = [HOME, RESIDENTS, LEADS, TASKS, MORE];
  const ACCOUNTING = [HOME, TASKS, COLLECTIONS, INBOX, MORE];
  const EXECUTIVE = [HOME, TASKS, INBOX, RESIDENTS, MORE];
  const BY_ROLE = {
    caregiver: CAREGIVER,
    home_admin: ADMINISTRATOR,
    placement_agent: PLACEMENT,
    resident_services_coordinator: RESIDENT_SERVICES,
    accounting_manager: ACCOUNTING,
    office_manager: EXECUTIVE,
    home_director: ADMINISTRATOR,
    app_manager: EXECUTIVE,
    executive_director: EXECUTIVE,
    compliance_manager: ADMINISTRATOR,
    it_department: EXECUTIVE,
    [String(null)]: ADMINISTRATOR,
    some_unknown_role: ADMINISTRATOR,
    home_overseer_typo: ADMINISTRATOR,
  };
  it.each(Object.entries(BY_ROLE))("tabs for %s", (role, expected) => {
    expect(shape(tabsForRole(role === "null" ? null : role))).toEqual(expected);
  });
  it("the tab sets are pinned", () => {
    expect(shape(TAB_SETS.caregiver)).toEqual(CAREGIVER);
    expect(shape(TAB_SETS.administrator)).toEqual(ADMINISTRATOR);
    expect(shape(TAB_SETS.placement)).toEqual(PLACEMENT);
    expect(shape(TAB_SETS.residentServices)).toEqual(RESIDENT_SERVICES);
    expect(shape(TAB_SETS.accounting)).toEqual(ACCOUNTING);
    expect(shape(TAB_SETS.executive)).toEqual(EXECUTIVE);
  });
  it("a tab the role cannot open is replaced, never shown", () => {
    // accounting_manager who could not open Collections or the Inbox
    const tabs = visibleTabs("accounting_manager", (p) => !["/finance-collections", "/communications"].includes(p));
    expect(tabs.map((t) => t.key)).toEqual(["home", "tasks", "alerts", "residents", "more"]);
    // nothing but Home open: the bar shrinks to Home + More
    expect(visibleTabs("executive_director", (p) => p === "/").map((t) => t.key)).toEqual(["home", "more"]);
    // caregiver and overseer sets are drawn as they are
    expect(visibleTabs("caregiver", () => false)).toBe(TAB_SETS.caregiver);
    expect(visibleTabs("home_overseer", () => false)).toBe(TAB_SETS.overseer);
  });
  it.each([
    ["caregiver", CaregiverHome, "caregiver", "Caregiver"],
    ["home_admin", AdministratorHome, "administrator", "Administrator"],
    ["placement_agent", PlacementHome, "placement", "Placement"],
    ["resident_services_coordinator", PlacementHome, "placement", "Placement"],
    ["accounting_manager", AccountingHome, "accounting", "Accounting"],
    ["office_manager", AccountingHome, "accounting", "Accounting"],
    ["home_director", AdministratorHome, "administrator", "Administrator"],
    ["app_manager", ExecutiveHome, "executive", "Executive"],
    ["executive_director", ExecutiveHome, "executive", "Executive"],
    ["compliance_manager", AdministratorHome, "administrator", "Administrator"],
    ["it_department", ExecutiveHome, "executive", "Executive"],
    [null, AdministratorHome, "administrator", "Administrator"],
    ["some_unknown_role", AdministratorHome, "administrator", "Administrator"],
  ])("home screen for %s", (role, Component, fab, label) => {
    const v = pickVariant(role);
    expect(v.Component).toBe(Component);
    expect(v.fabVariant).toBe(fab);
    expect(v.label).toBe(label);
  });
});
