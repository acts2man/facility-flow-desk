// @vitest-environment jsdom
// My Reports rendered for real in a DOM against a stub transport, plus the care-home Reports tab swap (switch on / off / other roles).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import MyReports from "@/components/overseer/myreports/MyReports";
import { setMyReportsTransport } from "@/lib/myReportsApi";
import { setReportTransport } from "@/lib/overseerReportApi";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const FA = "11111111-1111-4111-8111-111111111111";
const FB = "22222222-2222-4222-8222-222222222222";

const report = (over = {}) => ({
  ok: true, week_start: "2026-12-07", week_end: "2026-12-13", current_week: "2026-12-07", start_week: "2026-12-07",
  facility_id: null, include_test: false,
  homes: [{ facility_id: FA, home_number: "12", name: "Maple" }, { facility_id: FB, home_number: "14", name: "Oak" }],
  tasks: { state: "rows", note: null, rows: [{ ref_id: "t1", title: "Fix the thing", home_number: "12", home_name: "Maple", due_date: "2026-12-08", days_late: 2, bucket: "1-7", outcome: "Not done", detail: "Due Dec 8; days counted to today" }] },
  visits_over: { state: "rows", note: null, rows: [{ ref_id: "v1", home_number: "14", home_name: "Oak", visit_date: "2026-12-09", stayed_minutes: 100, allowed_minutes: 60, grace_minutes: 15, reason: "Staff shortage - short", detail: "Stayed 100 min, allowed 60 (+15 grace)" }] },
  visit_minutes: { state: "rows", note: null, visits_counted: 2, visits_not_counted: 1, stayed_minutes: 100, allowed_minutes: 90,
    homes: [{ facility_id: FB, home_number: "14", home_name: "Oak", visits: 2, not_counted: 1, stayed_minutes: 100, allowed_minutes: 90 }] },
  ...over,
});

function stub({ rep = report(), cards = [], fail = null } = {}) {
  const calls = [];
  const fn = async (name, args) => {
    calls.push({ name, args });
    if (fail === "refused" && name === "overseer_my_reports") return { data: null, error: { code: "42501", message: "You do not have access to this." } };
    if (name === "overseer_my_reports") return { data: typeof rep === "function" ? rep(args) : rep, error: null };
    if (name === "scorecard_list_for_home") return { data: { ok: true, scorecards: typeof cards === "function" ? cards(args) : cards }, error: null };
    return { data: null, error: { message: "unexpected " + name } };
  };
  fn.calls = calls;
  setMyReportsTransport(fn);
  setReportTransport(fn); // scorecards are read through the existing report API
  return fn;
}

let root, host;
async function render(props = {}) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(<MyReports facilityId={FA} {...props} />); });
  await act(async () => {});
  await act(async () => {});
}
const q = (s) => host.querySelector(s);
const qa = (s) => [...host.querySelectorAll(s)];
async function change(el, value) {
  await act(async () => {
    const proto = el.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => {}); await act(async () => {});
}
async function click(el) { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); await act(async () => {}); await act(async () => {}); }

afterEach(() => { if (root) act(() => root.unmount()); if (host) host.remove(); root = host = null; setMyReportsTransport(null); setReportTransport(null); });

describe("My Reports screen", () => {
  it("draws the four sections with the database's rows and numbers", async () => {
    stub();
    await render();
    expect(qa('[data-testid="task-row"]')).toHaveLength(1);
    expect(q('[data-testid="task-row"]').textContent).toContain("Fix the thing");
    expect(q('[data-testid="task-row"]').textContent).toContain("2 work days late");
    expect(qa('[data-testid="visit-over-row"]')).toHaveLength(1);
    expect(q('[data-testid="visit-over-row"]').textContent).toContain("Staff shortage");
    const tot = q('[data-testid="visit-minutes-total"]').textContent;
    expect(tot).toContain("Visits counted: 2");
    expect(tot).toContain("1 h 40 min");
    expect(tot).toContain("Not counted");
    expect(qa('[data-testid="visit-minutes-home"]')).toHaveLength(1);
    expect(q('[data-testid="my-reports-scorecards"]')).not.toBeNull();
  });

  it("first call asks for no week, the picked home (the page's home) is the default choice and goes to the database as a facility id", async () => {
    const t = stub();
    await render();
    const first = t.calls.find((c) => c.name === "overseer_my_reports");
    expect(first.args).toEqual({ p_week_start: null, p_facility_id: FA, p_include_test: false });
    expect(q('[data-testid="home-select"]').value).toBe(FA);
  });

  it("'All my homes' sends no facility id; 'show the test home' sends the flag", async () => {
    const t = stub();
    await render();
    await change(q('[data-testid="home-select"]'), "all");
    expect(t.calls.filter((c) => c.name === "overseer_my_reports").pop().args.p_facility_id).toBeNull();
    await click(q('[data-testid="include-test"]'));
    expect(t.calls.filter((c) => c.name === "overseer_my_reports").pop().args.p_include_test).toBe(true);
  });

  it("the week picker never offers a week before the start week or after this week", async () => {
    // Pin "today" inside the start week. Without this the expected list is only true during the week of 2026-12-07,
    // and the test failed on every branch from Monday 2026-12-14 on. Only Date is faked; timers stay real.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-10T18:00:00Z"));
    try {
      stub();
      await render();
      const opts = qa('[data-testid="week-select"] option').map((o) => o.value);
      expect(opts).toEqual(["2026-12-07"]);
      expect(q('[data-testid="week-next"]').disabled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("Scorecard section shows even when empty, with the plain sentence", async () => {
    const t = stub({ cards: [] });
    await render();
    expect(q('[data-testid="scorecards-none"]').textContent).toBe("No scorecards for this home this week.");
    // scorecards are read for the chosen home and the shown week, through the existing function
    const sc = t.calls.filter((c) => c.name === "scorecard_list_for_home");
    expect(sc).toHaveLength(1);
    expect(sc[0].args).toEqual({ p_facility_id: FA, p_week_start: "2026-12-07", p_limit: 20 });
  });

  it("with all homes chosen, scorecards are read once per home she has (the database's own list)", async () => {
    const t = stub({ cards: [] });
    await render();
    await change(q('[data-testid="home-select"]'), "all");
    const sc = t.calls.filter((c) => c.name === "scorecard_list_for_home").map((c) => c.args.p_facility_id);
    expect(new Set(sc)).toEqual(new Set([FA, FB]));
  });

  it("Scorecard section shows a card when the home has one (read only, no buttons)", async () => {
    stub({ cards: [{ id: "c1", kind: "resident", status: "submitted", scores: { computed: 5.4, overseer: 5.6, gap: 0.2, basis: "monday", gap_flag: false }, due_date: "2026-12-11", late_work_days: 0, submitted_at: "2026-12-10T20:00:00Z" }] });
    await render();
    expect(q('[data-testid="scorecard-resident"]').textContent).toContain("Computed 5.4");
    expect(q('[data-testid="scorecard-facility"]').textContent).toContain("Not started this week");
    expect(q('[data-testid="my-reports-scorecards"]').querySelectorAll("button, input, textarea, select").length).toBe(0);
  });

  it("empty sections say so; 'not tracked' sections keep the database's own reason and are not drawn as zero", async () => {
    stub({ rep: report({
      tasks: { state: "none", note: "No task due this week was late or left undone.", rows: [] },
      visits_over: { state: "not_tracked", note: "The guided visit is not switched on yet, so arrival, departure and visit minutes are not collected.", rows: [] },
      visit_minutes: { state: "not_tracked", note: "The guided visit is not switched on yet, so arrival, departure and visit minutes are not collected.", rows: [] },
    }) });
    await render();
    expect(q('[data-testid="tasks-none"]').textContent).toContain("No task due this week");
    expect(q('[data-testid="visits-over-not-tracked"]').textContent).toContain("not switched on yet");
    expect(q('[data-testid="visit-minutes-not-tracked"]').textContent).toContain("not switched on yet");
    expect(q('[data-testid="visit-minutes-total"]')).toBeNull();
  });

  it("a refusal shows a calm sentence and a Try again button, and no section rows", async () => {
    stub({ fail: "refused" });
    await render();
    expect(q('[data-testid="my-reports-error"]').textContent).toContain("You do not have access to this.");
    expect(q('[data-testid="task-row"]')).toBeNull();
    expect(q('[data-testid="my-reports-tasks"]')).toBeNull();
  });

  it("a missing function (migration not applied) says 'Not available yet.'", async () => {
    setMyReportsTransport(async () => ({ data: null, error: { code: "PGRST202", message: "Could not find the function" } }));
    await render();
    expect(q('[data-testid="my-reports-error"]').textContent).toContain("Not available yet.");
  });
});
