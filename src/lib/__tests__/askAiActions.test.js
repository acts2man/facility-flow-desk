import { describe, it, expect } from "vitest";
import { buildCalendarProposal, matchPerson, pacificInstant, pacificNow, ASK_AI_ACTIONS } from "../../../supabase/functions/_shared/askAiActions.ts";

const NOW = new Date("2026-12-30T18:00:00Z"); // Wed Dec 30, 10:00 Pacific
const people = [
  { user_id: "u1", name: "Mark Labella" },
  { user_id: "u2", name: "Mark Smith" },
  { user_id: "u3", name: "Nina Johnson" },
];

describe("Ask AI calendar proposal", () => {
  it("turns Pacific wall time into the right instant (winter = UTC-8)", () => {
    expect(pacificInstant("2026-12-31", "09:00")).toBe("2026-12-31T17:00:00.000Z");
    expect(pacificInstant("2026-07-01", "09:00")).toBe("2026-07-01T16:00:00.000Z"); // summer = UTC-7
  });
  it("knows today in Pacific, not UTC", () => {
    expect(pacificNow(new Date("2026-12-31T03:00:00Z")).date).toBe("2026-12-30");
  });
  it("builds the card for 'meeting with Mark 9 to 11 tomorrow'", () => {
    const r = buildCalendarProposal({ title: "Meeting with Nina", date: "2026-12-31", start_time: "09:00", end_time: "11:00" }, [people[2]], NOW);
    expect(r.error).toBeUndefined();
    expect(r.proposal.args.p_starts_at).toBe("2026-12-31T17:00:00.000Z");
    expect(r.proposal.args.p_ends_at).toBe("2026-12-31T19:00:00.000Z");
    expect(r.proposal.args.p_invites).toEqual(["u3"]);
    expect(r.proposal.args.p_people).toBeNull();
    expect(r.proposal.lines.join("\n")).toMatch(/Thursday, Dec 31, 9:00 AM to 11:00 AM \(Pacific time\)/);
  });
  it("refuses bad or past input", () => {
    expect(buildCalendarProposal({ title: "x", date: "2026-12-29", start_time: "09:00", end_time: "10:00" }, [], NOW).error).toMatch(/past/);
    expect(buildCalendarProposal({ title: "x", date: "2026-12-31", start_time: "11:00", end_time: "10:00" }, [], NOW).error).toMatch(/after/);
    expect(buildCalendarProposal({ title: "", date: "2026-12-31", start_time: "09:00", end_time: "10:00" }, [], NOW).error).toBeTruthy();
    expect(buildCalendarProposal({ title: "x", date: "tomorrow", start_time: "09:00", end_time: "10:00" }, [], NOW).error).toBeTruthy();
  });
  it("asks when a name matches more than one person", () => {
    expect(matchPerson(people, "mark").status).toBe("many");
    expect(matchPerson(people, "Mark Labella").status).toBe("one");
    expect(matchPerson(people, "Zed").status).toBe("none");
  });
  it("only allows the calendar and resident appointment actions", () => {
    expect([...ASK_AI_ACTIONS]).toEqual(["calendar_event_add", "resident_appointment_add", "resident_compliance_date", "task_add_self", "task_add_note", "task_mark_done", "task_extension", "calendar_event_cancel", "calendar_event_move"]);
  });
});
