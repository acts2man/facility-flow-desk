// @vitest-environment jsdom
// Overseer schedule, view only (Troy 2026-12-03, one source of truth). This mounts the REAL Scheduling page twice with a
// stubbed data layer: once as a home_overseer and once as an executive_director. It proves the overseer's board
//   * reads ONLY the narrow view (getPeriodAssignmentsOverseer) and never the table, pay-rate, timecard, link, split,
//     notice or override readers;
//   * shows only her homes, the current pay period, "Unassigned name" for a chip with no linked caregiver, and no write,
//     copy, staff rail, download, manual-break, view-switch or period-navigation control;
// and that the executive's board is unchanged (reads the table and every reader as before, never the view).
// The migration's own safety properties are pinned in overseerScheduleView.test.js and proved on live in
// supabase/tests/overseer_schedule_read/PROOF_RESULT.txt.
import { describe, it, expect, vi, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const { S, HOME_MINE, HOME_OTHER, PERIOD, track } = vi.hoisted(() => {
  const S = { role: "home_overseer", calls: {}, bootstrapArgs: [] };
  const track = (name, value) => (...args) => { S.calls[name] = (S.calls[name] || 0) + 1; return Promise.resolve(typeof value === "function" ? value(...args) : value); };
  return {
    S, track, HOME_MINE: "home-16", HOME_OTHER: "home-02",
    PERIOD: { period_start: "2026-11-28", period_end: "2026-12-11", week1_start: "2026-11-28", week2_start: "2026-12-05", lock_at: null },
  };
});
vi.mock("@/api/base44Client", () => ({ base44: { entities: new Proxy({}, { get: () => ({ filter: async () => [], list: async () => [], update: async () => ({}), create: async () => ({}) }) }), auth: { me: async () => ({}) } } }));

vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", role: "user", email: "x@example.com" }, functionalRole: S.role, additionalRoles: [] }) }));
vi.mock("@/hooks/useOverseerAccess", () => ({ useOverseerAccess: ({ enabled } = {}) => {
  if (enabled) S.calls.overseerAccess = (S.calls.overseerAccess || 0) + 1;
  return { loading: false, access: enabled ? { homes: [{ facility_id: HOME_MINE }] } : null, error: null };
} }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast() {} }) }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { from: () => { throw new Error("unexpected direct table read"); }, rpc: () => { throw new Error("unexpected rpc"); } } }));
vi.mock("@/lib/unavailabilityConflicts", async (orig) => ({ ...(await orig()), fetchAcknowledgedUnavailability: track("fetchAcknowledgedUnavailability", []) }));
vi.mock("@/lib/schedulingData", async (orig) => {
  const real = await orig();
  const homes = [HOME_OTHER, HOME_MINE].map((id, i) => ({ id, home_number: String(i + 2), n: i + 2, name: `Home ${id}`, llc_id: `LLC-${i}`, llc_label: `LLC ${i}`, capacity: 6, break_count: 3 }));
  const staff = [{ id: "s1", first: "Ana", last: "Linked", name: "Ana Linked", aka: [], role: "caregiver", status: "active", email: null, phone: null }];
  return {
    ...real,
    getSchedulingBootstrap: track("getSchedulingBootstrap", (opts) => (S.bootstrapArgs.push(opts), {
      staff, staffById: { s1: staff[0] }, homes,
      facById: Object.fromEntries(homes.map((h) => [h.id, { ...h, status: "active", facility_type: "main" }])),
      llcOptions: homes.map((h) => ({ llc_id: h.llc_id, label: h.llc_label })), llcLabelFor: (c) => c, docNounForFacility: () => "Timesheet",
    })),
    getPayPeriod: track("getPayPeriod", (a) => ((S.anchors ||= []).push(a ?? null), PERIOD)),
    getPeriodAssignments: track("getPeriodAssignments", [
      { id: "a1", facility_id: HOME_MINE, service_date: "2026-12-01", slot: 1, staff_id: "s1", status: "scheduled", source_name: "TABLE-SOURCE-NAME" },
    ]),
    getPeriodAssignmentsOverseer: track("getPeriodAssignmentsOverseer", [
      { id: "a1", facility_id: HOME_MINE, service_date: "2026-12-01", slot: 1, staff_id: "s1", status: "scheduled", name_hidden: false },
      { id: "a2", facility_id: HOME_MINE, service_date: "2026-12-02", slot: 1, staff_id: null, status: "scheduled", name_hidden: true },
    ]),
    getStaffWithPayRate: track("getStaffWithPayRate", new Set()),
    getPeriodSplitMeta: track("getPeriodSplitMeta", []),
    getPeriodTimesheetLinks: track("getPeriodTimesheetLinks", {}),
    getPeriodTimecards: track("getPeriodTimecards", []),
    getUserDisplayNames: track("getUserDisplayNames", {}),
  };
});

import Scheduling from "@/pages/Scheduling";
import { MemoryRouter } from "react-router-dom";

let root, host;
async function mount(role, url = "/scheduling") {
  S.role = role; S.calls = {}; S.bootstrapArgs = [];
  host = document.createElement("div"); document.body.appendChild(host);
  root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => { root.render(<MemoryRouter initialEntries={[url]}><QueryClientProvider client={qc}><Scheduling /></QueryClientProvider></MemoryRouter>); });
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}
afterEach(async () => { await act(async () => root?.unmount()); host?.remove(); document.body.innerHTML = ""; });
const text = () => document.body.textContent;
const buttons = () => [...document.querySelectorAll("button")].map((b) => (b.getAttribute("aria-label") || b.textContent).trim());

describe("Scheduling board as a home_overseer (view only)", () => {
  it("reads only the narrow view, never the table or any pay / timecard / link / split / notice / override reader", async () => {
    await mount("home_overseer");
    expect(S.calls.getPeriodAssignmentsOverseer).toBeGreaterThan(0);
    for (const f of ["getPeriodAssignments", "getStaffWithPayRate", "getPeriodSplitMeta", "getPeriodTimesheetLinks", "getPeriodTimecards", "fetchAcknowledgedUnavailability", "getUserDisplayNames"]) {
      expect(S.calls[f] || 0, f).toBe(0);
    }
  });
  it("shows only her home, the 'Unassigned name' label, and no write / copy / staff / download / manual-break / switch / navigation control", async () => {
    await mount("home_overseer");
    expect(text()).toContain(`Home ${HOME_MINE}`);
    expect(text()).not.toContain(`Home ${HOME_OTHER}`);
    expect(text()).toContain("Ana Linked");
    expect(text()).toContain("Unassigned name");
    expect(text()).not.toContain("TABLE-SOURCE-NAME");
    expect(text()).toContain("View only: your homes, current and last pay period.");
    const b = buttons();
    for (const bad of ["Copy forward", "Staff", "Download", "Previous pay period", "Next pay period", "Day", "Week", "Month", "Today"]) {
      expect(b.some((x) => x === bad || x.startsWith(`${bad} `) || x.endsWith(` ${bad}`)), bad).toBe(false);
    }
    expect(b.some((x) => /Manual breaks/.test(x))).toBe(false);
    expect(text()).not.toContain("+ assign");
    expect(document.querySelector('[draggable="true"]')).toBe(null);
    expect(document.querySelector(".cursor-pointer")).toBe(null);
  });
  it("offers Current period and Last period (owner decision 2026-12-18), and Last period asks for the period 14 days back, never further", async () => {
    await mount("home_overseer");
    const btn = (label) => [...document.querySelectorAll("button")].find((x) => x.textContent.trim() === label);
    expect(btn("Current period")).toBeTruthy();
    expect(btn("Last period")).toBeTruthy();
    S.anchors = [];
    await act(async () => { btn("Last period").click(); });
    for (let i = 0; i < 3; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const back = S.anchors.filter(Boolean);
    expect(back.length).toBeGreaterThan(0);
    const today = new Date(new Date().toLocaleString("en-US", { timeZone: "America/Los_Angeles" }));
    const daysBack = Math.round((Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()) - Date.parse(back[back.length - 1] + "T00:00:00Z")) / 86400000);
    expect(daysBack).toBe(14);
    // Pressing Last period again changes nothing: it is the furthest back she can go.
    const before = S.anchors.length;
    await act(async () => { btn("Last period").click(); });
    for (let i = 0; i < 3; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(S.anchors.slice(before).filter((a) => a && a !== back[back.length - 1])).toEqual([]);
  });
});

describe("Scheduling board as a home_overseer: which staff it asks for", () => {
  it("asks for ONLY the caregivers on shifts at her homes (not the whole directory), and flags no one for 'No email'", async () => {
    await mount("home_overseer");
    expect(S.bootstrapArgs.length).toBeGreaterThan(0);
    for (const a of S.bootstrapArgs) expect(a).toEqual({ staffIds: ["s1"] });
    expect(text()).toContain("Ana Linked");
    expect(text()).not.toMatch(/No email on file/i);
  });
});

describe("Scheduling board as an executive_director (unchanged)", () => {
  it("reads the table and every reader as before, never the view, and keeps its controls", async () => {
    await mount("executive_director");
    expect(S.calls.getPeriodAssignmentsOverseer || 0).toBe(0);
    expect(S.calls.overseerAccess || 0).toBe(0);
    for (const a of S.bootstrapArgs) expect(a).toBeUndefined();
    for (const f of ["getPeriodAssignments", "getStaffWithPayRate", "getPeriodSplitMeta", "getPeriodTimesheetLinks", "getPeriodTimecards", "fetchAcknowledgedUnavailability"]) {
      expect(S.calls[f] || 0, f).toBeGreaterThan(0);
    }
    expect(text()).toContain(`Home ${HOME_OTHER}`);
    expect(text()).not.toContain("Unassigned name");
    const b = buttons();
    for (const want of ["Previous pay period", "Next pay period"]) expect(b, want).toContain(want);
    expect(b.some((x) => /Copy forward/.test(x))).toBe(true);
    expect(b.some((x) => /Download/.test(x))).toBe(true);
  });
});
