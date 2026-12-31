// Ask AI: move or cancel the person's OWN calendar entry. PURE helpers; nothing here saves anything.
// Only an entry the person created, with nobody else on it and no resident or home attached (so no tasks, invites or
// visits hang off it). Anything else is done on the calendar screen.
import { isDateString, isTimeString, pacificInstant, pacificNow, prettyWhen } from "./askAiActions.ts";

export type CalEntry = {
  id: string; kind: string; title: string; facility_id: string | null; resident_id: string | null;
  starts_at: string; ends_at: string; notes: string | null; created_by: string | null; cancelled_at: string | null;
  other_reason?: string | null; location_type?: string | null; location_name?: string | null; location_address?: string | null;
  location_facility_id?: string | null;
};

/** Entry is eligible only when it is mine, active, plain, and nobody else is on it. */
export function isPlainOwnEntry(e: CalEntry | null | undefined, userId: string, otherPeople: number): boolean {
  return !!e && !!userId && e.created_by === userId && !e.cancelled_at && !e.resident_id && !e.facility_id && otherPeople === 0;
}

const PACIFIC = "America/Los_Angeles";
export function pacificParts(iso: string) {
  const d = new Date(iso);
  const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-CA", { timeZone: PACIFIC, hourCycle: "h23", ...o }).format(d);
  return { date: f({ year: "numeric", month: "2-digit", day: "2-digit" }), time: f({ hour: "2-digit", minute: "2-digit" }) };
}
const whenOf = (e: CalEntry) => { const s = pacificParts(e.starts_at), n = pacificParts(e.ends_at); return { date: s.date, start: s.time, end: n.time }; };
const describe = (e: CalEntry) => { const w = whenOf(e); return `${e.title} — ${prettyWhen(w.date, w.start, w.end)}`; };

export function entryLabel(e: CalEntry): string { return `${describe(e)} [entry_id ${e.id}]`; }

export function buildCalendarCancelProposal(e: CalEntry, reason?: string | null) {
  const why = typeof reason === "string" && reason.trim() ? reason.trim().slice(0, 500) : null;
  const lines = [`Remove: ${describe(e)}`, "From: your own calendar"];
  if (why) lines.push(`Reason: ${why}`);
  return {
    proposal: {
      type: "proposal" as const, action: "calendar_event_cancel" as const, heading: "Remove this from your calendar?",
      lines, args: { id: e.id, reason: why }, audit: { entry: e.id, title: e.title, was: whenOf(e), reason: why },
    },
  };
}

export function buildCalendarMoveProposal(e: CalEntry, input: { new_date?: string; new_start_time?: string; new_end_time?: string }, now: Date = new Date()) {
  const cur = whenOf(e);
  const date = input.new_date || cur.date, start = input.new_start_time || cur.start, end = input.new_end_time || cur.end;
  if (!isDateString(date)) return { error: "I need the new date as YYYY-MM-DD. Ask the person which day." };
  if (!isTimeString(start) || !isTimeString(end)) return { error: "I need the new times as 24-hour HH:MM, Pacific. Ask the person." };
  const startIso = pacificInstant(date, start), endIso = pacificInstant(date, end);
  if (!startIso || !endIso || Date.parse(endIso) <= Date.parse(startIso)) return { error: "The end time must be after the start time on the same day." };
  if (date < pacificNow(now).date) return { error: `That date (${date}) is in the past.` };
  if (date === cur.date && start === cur.start && end === cur.end) return { error: "That is the time it already has. Ask the person what should change." };
  const args = {
    p_id: e.id, p_kind: e.kind, p_title: e.title, p_facility_id: null, p_resident_id: null,
    p_starts_at: startIso, p_ends_at: endIso, p_notes: e.notes ?? null, p_people: null, p_add_tasks: false,
    p_location_type: e.location_type ?? null, p_location_name: e.location_name ?? null, p_location_address: e.location_address ?? null,
    p_location_facility_id: e.location_facility_id ?? null, p_other_reason: e.other_reason ?? null, p_invites: null,
  };
  return {
    proposal: {
      type: "proposal" as const, action: "calendar_event_move" as const, heading: "Move this calendar event?",
      lines: [`What: ${e.title}`, `Now: ${prettyWhen(cur.date, cur.start, cur.end)}`, `Move to: ${prettyWhen(date, start, end)}`, "On: your own calendar"],
      args, audit: { entry: e.id, title: e.title, was: cur, now: { date, start, end } },
    },
  };
}
