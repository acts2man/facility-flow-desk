import { describe, it, expect } from "vitest";
import { isPlainOwnEntry, buildCalendarCancelProposal, buildCalendarMoveProposal } from "../../../supabase/functions/_shared/askAiCalendarChange.ts";

const e = (o = {}) => ({ id: "e1", kind: "meeting", title: "Meeting with M", facility_id: null, resident_id: null, starts_at: "2027-01-05T17:00:00Z", ends_at: "2027-01-05T19:00:00Z", notes: "n", created_by: "u1", cancelled_at: null, ...o });
const NOW = new Date("2026-12-30T20:00:00Z");

describe("askAiCalendarChange", () => {
  it("only plain own entries", () => {
    expect(isPlainOwnEntry(e(), "u1", 0)).toBe(true);
    expect(isPlainOwnEntry(e(), "u1", 1)).toBe(false);
    expect(isPlainOwnEntry(e({ created_by: "x" }), "u1", 0)).toBe(false);
    expect(isPlainOwnEntry(e({ resident_id: "r" }), "u1", 0)).toBe(false);
    expect(isPlainOwnEntry(e({ facility_id: "f" }), "u1", 0)).toBe(false);
    expect(isPlainOwnEntry(e({ cancelled_at: "2026-01-01" }), "u1", 0)).toBe(false);
  });
  it("cancel card names the event and keeps the reason", () => {
    const p = buildCalendarCancelProposal(e(), " he is out ").proposal;
    expect(p.action).toBe("calendar_event_cancel");
    expect(p.args).toEqual({ id: "e1", reason: "he is out" });
    expect(p.lines.join(" ")).toMatch(/Meeting with M/);
  });
  it("move keeps everything else and changes only the time", () => {
    const p = buildCalendarMoveProposal(e(), { new_date: "2027-01-06", new_start_time: "10:00", new_end_time: "11:30" }, NOW).proposal;
    expect(p.action).toBe("calendar_event_move");
    expect(p.args).toMatchObject({ p_id: "e1", p_title: "Meeting with M", p_kind: "meeting", p_notes: "n", p_people: null, p_resident_id: null });
    expect(p.args.p_starts_at).toBe("2027-01-06T18:00:00.000Z");
    expect(p.lines.join(" ")).toMatch(/Now:.*Move to:/);
  });
  it("move refuses past, bad order and no change", () => {
    expect(buildCalendarMoveProposal(e(), { new_date: "2026-12-01" }, NOW).error).toMatch(/past/);
    expect(buildCalendarMoveProposal(e(), { new_start_time: "12:00", new_end_time: "11:00" }, NOW).error).toMatch(/after/);
    expect(buildCalendarMoveProposal(e(), {}, NOW).error).toMatch(/already/);
  });
});
