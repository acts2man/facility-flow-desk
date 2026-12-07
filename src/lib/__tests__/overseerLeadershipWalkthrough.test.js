// Pure rules for the leadership walkthrough view.
import { describe, it, expect } from "vitest";
import {
  formatDay, rowHeading, rowCountsLine, indexOpenTasks, linkedTaskState, describeAnswers, summarizeAnswers,
  orderForReading, overseerNamesForHome, walkthroughStatusLabel, TASKS_UNAVAILABLE_TEXT,
} from "@/lib/overseerLeadershipWalkthroughLogic";

const T_OPEN = "aaaaaaaa-0000-4000-8000-000000000001";
const T_CLOSED = "aaaaaaaa-0000-4000-8000-000000000002";
const today = { ok: true, tasks: [{ id: T_OPEN, status: "rework", due_date: "2026-12-10", urgent: true }] };

describe("headings", () => {
  it("formats a plain date without timezone math", () => {
    expect(formatDay("2026-12-04")).toBe("Dec 4, 2026");
    expect(formatDay("2026-01-31")).toBe("Jan 31, 2026");
    expect(formatDay(null)).toBe("Date not recorded");
  });
  it("names the status, including a draft that is not submitted", () => {
    expect(walkthroughStatusLabel("submitted")).toBe("Submitted");
    expect(walkthroughStatusLabel("draft")).toMatch(/not submitted/);
    expect(rowHeading({ walkthrough_date: "2026-12-04", status: "submitted" })).toBe("Dec 4, 2026 - Submitted");
    expect(rowCountsLine({ met: 3, needs_attention: 1 })).toBe("Met 3, Needs attention 1, Not met 0");
  });
});

describe("linked task open / closed", () => {
  it("open when overseer_today lists it, closed when it does not, none when the answer made no task", () => {
    const idx = indexOpenTasks(today);
    expect(linkedTaskState({ task_id: T_OPEN }, idx)).toMatchObject({ kind: "open", label: "Open - sent back for rework", dueDate: "2026-12-10" });
    expect(linkedTaskState({ task_id: T_CLOSED }, idx)).toEqual({ kind: "closed", label: "Closed" });
    expect(linkedTaskState({ task_id: null }, idx).kind).toBe("none");
  });
  it("claims nothing when the open list could not be loaded", () => {
    for (const bad of [null, { ok: false, error: "x" }, { ok: true }]) {
      expect(indexOpenTasks(bad)).toBeNull();
    }
    expect(linkedTaskState({ task_id: T_CLOSED }, null)).toEqual({ kind: "unknown", label: TASKS_UNAVAILABLE_TEXT });
    expect(linkedTaskState({ task_id: null }, null).kind).toBe("none");
  });
});

describe("answers", () => {
  const answers = [
    { id: "a1", item_id: "i1", label: "Floors", status: "met", note: null, urgent: false, photo_paths: [] },
    { id: "a2", item_id: "i2", label: "Leak", status: "not_met", note: " under sink ", urgent: true, photo_paths: ["w/1.jpg", "w/2.jpg"], task_id: T_OPEN, maintenance_route: "refer" },
    { id: "a3", item_id: "i3", label: "Pantry", status: "needs_attention", note: "", urgent: false, photo_paths: null, task_id: T_CLOSED },
    { id: "a4", item_id: "i4", label: "Extra", status: "na" },
    { id: "a5", item_id: "i5", label: "Blank", status: null },
  ];
  const d = describeAnswers(answers, indexOpenTasks(today));
  it("keeps every answer, in the server's order", () => {
    expect(d.map((a) => a.id)).toEqual(["a1", "a2", "a3", "a4", "a5"]);
    expect(describeAnswers(undefined, null)).toEqual([]);
  });
  it("carries note, urgent flag, photo paths and route", () => {
    expect(d[1]).toMatchObject({ note: "under sink", urgent: true, photoPaths: ["w/1.jpg", "w/2.jpg"], route: "refer", flagged: true, statusText: "Not met" });
    expect(d[2].photoPaths).toEqual([]);
    expect(d[4].statusText).toBe("Not answered");
  });
  it("summarizes counts, tasks and photos", () => {
    expect(summarizeAnswers(d)).toEqual({ total: 5, met: 1, needsAttention: 1, notMet: 1, na: 1, unanswered: 1, urgent: 1, tasks: 2, openTasks: 1, photos: 2 });
  });
  it("can put urgent, then flagged items first without dropping any", () => {
    const o = orderForReading(d, true);
    expect(o.map((a) => a.id)).toEqual(["a2", "a3", "a1", "a4", "a5"]);
    expect(orderForReading(d, false)).toBe(d);
  });
});

describe("overseer names for a home", () => {
  const access = [{ user_id: "u1", user_email: "Pat@x.org" }, { user_id: "u2", user_email: "lee@x.org" }, { user_id: "u3", user_email: "none@x.org" }];
  const assignments = [{ user_email: "pat@x.org", assigned_role: "home_overseer" }, { user_email: "lee@x.org", assigned_role: "home_director" }];
  const profiles = [{ id: "u1", email: "pat@x.org", first_name: "Pat", last_name: "Lee" }];
  it("lists only people who hold the overseer role AND have access to this home", () => {
    expect(overseerNamesForHome(access, assignments, profiles)).toEqual(["Pat Lee"]);
  });
  it("falls back to the email when there is no profile name, and is empty when nobody matches", () => {
    expect(overseerNamesForHome(access, assignments, [])).toEqual(["Pat@x.org"]);
    expect(overseerNamesForHome([], assignments, profiles)).toEqual([]);
    expect(overseerNamesForHome(null, null, null)).toEqual([]);
  });
});
