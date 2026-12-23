// @vitest-environment jsdom
// Overseer calendar round 2 (Kristine, 2026-12-23): an item opened on the calendar. A request to join has Accept / Decline and
// nothing else; a place shows with a map link; a doctor's appointment points to the resident's ride form; a task can be shown
// on another day without its due date moving.
import { describe, it, expect, vi, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { MemoryRouter } from "react-router-dom";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const rpc = vi.hoisted(() => ({ calls: [] }));
vi.mock("@/lib/calendarApi", () => ({
  calendarEntryCheck: async () => ({ ok: true }),
  calendarEntryCancel: async () => ({ ok: true }),
  calendarEntryFollowup: async () => ({ ok: true }),
  calendarEntryRespond: async (id, accept) => { rpc.calls.push(["respond", id, accept]); return { ok: true }; },
  calendarTaskPlanSet: async (id, date) => { rpc.calls.push(["plan", id, date]); return { ok: true }; },
  currentPosition: async () => null,
}));
import CalendarItemDialog from "@/components/calendar/CalendarItemDialog";
import { pacificInstant } from "@/lib/overseerCalendar";

let root; let host;
afterEach(() => { act(() => root?.unmount()); host?.remove(); rpc.calls = []; });
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
function mount(item, extra = {}) {
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  act(() => root.render(
    <MemoryRouter><CalendarItemDialog item={item} open onOpenChange={() => {}} me="mark" today="2026-12-23" onChanged={() => {}} {...extra} /></MemoryRouter>,
  ));
}
const btn = (t) => [...document.querySelectorAll("button, a")].find((el) => el.textContent.trim() === t);

const request = {
  id: "entry:e1", source: "entry", entry_id: "e1", user_id: "mark", kind: "doctor_appointment", title: "Sally to Dr. Lee",
  date: "2026-12-24", starts_at: pacificInstant("2026-12-24", "14:00"), ends_at: pacificInstant("2026-12-24", "15:00"),
  my_response: "invited", can_respond: true, invited_by_name: "Kristine Griffis", can_check_in: false, can_change: false,
  resident_id: "r1", location: { type: "doctor_office", name: "Dr. Lee", address: "5 Clinic Way", facility_id: null },
  people: [{ user_id: "k", name: "Kristine Griffis", response: "accepted", invited: false }, { user_id: "mark", name: "Mark Labella", response: "invited", invited: true }],
};

describe("calendar item", () => {
  it("a request shows who asked, the place with a map link, and only Accept / Decline", async () => {
    mount(request);
    const text = document.body.textContent;
    expect(text).toContain("Kristine Griffis asked you to join this.");
    expect(text).toContain("Doctor's office: Dr. Lee, 5 Clinic Way");
    expect(btn("Open in Maps").getAttribute("href")).toContain("5%20Clinic%20Way");
    expect(btn("Follow-up task")).toBeUndefined();
    expect(btn("Check in")).toBeUndefined();
    expect(text).toContain("Need a ride or Modivcare?");
    expect(document.querySelector('a[href="/residents/r1?tab=transportation"]')).not.toBeNull();
    await act(async () => btn("Accept").click()); await flush();
    expect(rpc.calls).toEqual([["respond", "e1", true]]);
  });

  it("a task can be shown on another day, and says when that is after the due date", async () => {
    mount({ id: "task:t1", source: "task", task_id: "t1", user_id: "mark", title: "Christmas dinner deliveries", date: "2026-12-23",
      due_date: "2026-12-23", planned_date: null, can_plan: true, all_day: true, state: "open" });
    await act(async () => btn("Show on another day").click());
    expect(document.body.textContent).toContain("stays the same");
    expect(document.body.textContent).toContain("after the due date");
    await act(async () => btn("Move it").click()); await flush();
    expect(rpc.calls).toEqual([["plan", "t1", "2026-12-24"]]);
  });

  it("someone else's task cannot be moved", () => {
    mount({ id: "task:t2", source: "task", task_id: "t2", user_id: "k", title: "x", date: "2026-12-23", due_date: "2026-12-23", can_plan: false, all_day: true });
    expect(btn("Show on another day")).toBeUndefined();
  });
});
