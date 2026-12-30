/**
 * @vitest-environment jsdom
 *
 * Care Home Reports page, mounted for real in jsdom (createRoot inside act, mocked auth / Supabase / facility list).
 * jsdom only: no real browser, no real database, and Radix's dropdowns are opened with synthetic pointer events.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const state = vi.hoisted(() => ({ role: "executive_director", rpc: [], rows: [] }));

vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ functionalRole: state.role }) }));
vi.mock("@/lib/supabaseClient", () => ({
  supabase: { rpc: (name, args) => { state.rpc.push({ name, args }); return Promise.resolve({ data: state.rows, error: null }); } },
}));
vi.mock("@/api/base44Client", () => ({
  base44: { entities: { Facility: { list: () => Promise.resolve([
    { id: "f12", name: "#12 Twelve Oaks", home_number: "12", status: "active", facility_type: "main", llc_id: "L1" },
    { id: "f7", name: "#7 Seven Pines", home_number: "7", status: "active", facility_type: "main", llc_id: "L1" },
    { id: "f5", name: "#5 Test Home", home_number: "5", status: "active", facility_type: "main", llc_id: "L1" },
    { id: "fx", name: "Numberless", home_number: null, status: "active", facility_type: "main", llc_id: "L1" },
  ]) } } },
}));
vi.mock("@/lib/reportExporters", () => ({ exportCSV: vi.fn(), exportXLSX: vi.fn(), exportPDF: vi.fn() }));

const R = (o) => ({ overseer_id: "o1", overseer_name: "Ana Alvarez", section: "tasks", state: "none", note: "x", home_number: null, home_name: null,
  item: null, item_date: null, days: null, bucket: null, outcome: null, reason: null, detail: null, ref_id: null, ...o });
const ROWS = [
  R({ section: "tasks", state: "rows", home_number: "12", home_name: "Twelve Oaks", item: "Fire drill log", item_date: "2026-12-02", days: 9, bucket: "8-14 days late (second week)", outcome: "Done late", ref_id: "t1", note: null }),
  R({ section: "tasks", state: "rows", home_number: "7", home_name: "Seven Pines", item: "Smoke detector check", item_date: "2026-12-02", days: 3, bucket: "1-7 days late", outcome: "Not done", ref_id: "t2", note: null }),
  R({ section: "walkthroughs", state: "none", note: "No unfinished walkthrough draft is past its due date." }),
  R({ section: "visits", state: "not_tracked", note: "The guided visit is not switched on yet." }),
  R({ section: "extensions", state: "not_tracked", note: "Extension requests are not live." }),
];

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let container, root, CareHomeReports;

async function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(React.createElement(QueryClientProvider, { client }, React.createElement(CareHomeReports)));
  });
  // the report screen is lazy-loaded: wait (bounded) until it has either rendered or been refused
  for (let i = 0; i < 100 && container.textContent.includes("Loading..."); i++) {
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  }
}

async function open(el) {
  await act(async () => {
    el.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "mouse" }));
    el.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, button: 0 }));
    el.dispatchEvent(new window.PointerEvent("pointerup", { bubbles: true, button: 0, pointerType: "mouse" }));
    el.dispatchEvent(new window.MouseEvent("click", { bubbles: true, button: 0 }));
  });
}

beforeEach(async () => {
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  window.HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
  window.HTMLElement.prototype.releasePointerCapture = vi.fn();
  window.PointerEvent = window.PointerEvent || window.MouseEvent;
  window.ResizeObserver = window.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} };
  window.history.replaceState(null, "", "/care-home-reports");
  state.role = "executive_director"; state.rpc = []; state.rows = ROWS;
  container = document.createElement("div"); document.body.appendChild(container);
  root = createRoot(container);
  ({ default: CareHomeReports } = await import("@/pages/CareHomeReports"));
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); document.body.innerHTML = ""; });

describe("Care Home Reports page (jsdom)", () => {
  it("an executive: heading, Report Type dropdown with the report, Home and Week pickers, and the report itself", async () => {
    await mount();
    expect(container.querySelector("h1").textContent).toBe("Care Home Reports");
    expect(container.textContent).toContain("Report Type");
    expect(container.textContent).toContain("Overseer accountability");
    expect(container.textContent).toContain("All Homes");
    expect(container.textContent).toContain("This week:");
    expect(container.querySelector('[data-testid="home-picker"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="week-picker"]')).toBeTruthy();
    expect(container.querySelectorAll('[data-testid="overseer-block"]').length).toBe(1);
    expect(state.rpc).toHaveLength(1);
    expect(state.rpc[0].name).toBe("overseer_accountability_report");
    expect(state.rpc[0].args.p_week_start).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(container.textContent).toContain("Fire drill log");
    expect(container.textContent).toContain("Smoke detector check");
  });

  it("the Report Type dropdown shows the group heading and the report", async () => {
    await mount();
    const trigger = [...container.querySelectorAll('button[role="combobox"]')].find((b) => b.textContent.includes("Overseer accountability"));
    expect(trigger).toBeTruthy();
    await open(trigger);
    const listbox = document.body.querySelector('[role="listbox"]');
    expect(listbox, "dropdown opened").toBeTruthy();
    expect(listbox.textContent).toContain("Overseer Accountability");
    expect(listbox.querySelectorAll('[role="option"]')).toHaveLength(3);
    expect(listbox.querySelectorAll('[role="option"]')[0].textContent).toBe("Overseer accountability");
  });

  it("the Home picker lists numbered active homes only (no home 5, no numberless home) and narrows the report", async () => {
    await mount();
    await open(container.querySelector('[data-testid="home-picker"]'));
    const opts = [...document.body.querySelectorAll('[role="option"]')];
    expect(opts.map((o) => o.textContent)).toEqual(["All Homes", "#7 Seven Pines", "#12 Twelve Oaks"]);
    const twelve = opts.find((o) => o.textContent === "#12 Twelve Oaks");
    await open(twelve);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(container.textContent).toContain("Fire drill log");
    expect(container.textContent).not.toContain("Smoke detector check");
    expect(container.textContent).toContain("#12 Twelve Oaks only");
    expect(container.textContent).toContain("Not tracked yet - The guided visit is not switched on yet");
    expect(state.rpc).toHaveLength(1);   // narrowing is on screen only; the week alone goes to the database
  });

  it.each(["home_director", "compliance_manager"])(
    "%s: only Walkthrough timing is offered; it is the one database call (never the accountability report)", async (role) => {
      state.role = role;
      state.rows = { first_week: "2026-11-09", last_week: "2026-12-28", weeks: 8, tracked_since: "2026-12-10", enforced: true,
        steps: [{ step_no: 1, title: "Greeting" }],
        visits: [{ visit_id: "v1", overseer_id: "o1", overseer_name: "Ana Alvarez", week_start: "2026-12-28", visit_date: "2026-12-28",
          home_number: "12", home_name: "Twelve Oaks", checked_out: true, active_minutes: 85, over: true, over_reason: "Staff shortage - two out",
          interruptions: [{ kind: "pause", reason: "Other", reason_text: "Family visit", started_at: "2026-12-28T17:20:00Z", ended_at: "2026-12-28T17:25:00Z", minutes: 5, open: false }],
          steps: [{ step_no: 1, minutes: 5 }] }] };
      await mount();
      expect(container.querySelector('[data-testid="overseer-block"]')).toBeNull();
      expect(state.rpc.map((c) => c.name)).toEqual(["walkthrough_timing_report"]);
      expect(container.querySelector('[data-testid="walkthrough-timing-weekly"]')).toBeTruthy();
      expect(container.textContent).toContain("Ana Alvarez");
      expect(container.textContent).toContain("Family visit");
    });

  it.each(["office_manager", "placement_agent", "accounting_manager", "caregiver"])(
    "%s: no report in the dropdown, and the database function is never called", async (role) => {
      state.role = role;
      await mount();
      expect(container.textContent).toContain("You don't have access to any care home report.");
      expect(container.querySelector('[data-testid="overseer-block"]')).toBeNull();
      expect(state.rpc).toHaveLength(0);
    });

  it("a pasted ?report= link to a report the seat cannot run shows nothing for that seat", async () => {
    state.role = "office_manager";
    window.history.replaceState(null, "", "/care-home-reports?report=overseer_accountability");
    await mount();
    expect(container.querySelector('[data-testid="overseer-block"]')).toBeNull();
    expect(state.rpc).toHaveLength(0);
  });
});
