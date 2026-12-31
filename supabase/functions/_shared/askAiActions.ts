// Ask AI "do it for me" actions. PURE helpers (no Deno or network calls) so vitest can run them.
//
// The rule that matters: the model never saves anything. It may only PROPOSE. A proposal is built here from the person's own
// typed request, shown to them as a card, and the write happens in the browser when they press Confirm, through the same
// database function the screen uses, as the signed-in person. Nothing here uses the service role.

export const PACIFIC = "America/Los_Angeles";

export const CALENDAR_KINDS = [
  "meeting", "resident_visit", "doctor_appointment", "doctor_call", "caregiver_training", "purchasing", "admin_work", "other",
] as const;
export type CalendarKind = (typeof CALENDAR_KINDS)[number];

const KIND_LABEL: Record<string, string> = {
  meeting: "Meeting", resident_visit: "Resident visit", doctor_appointment: "Doctor's appointment", doctor_call: "Doctor call",
  caregiver_training: "Caregiver training", purchasing: "Purchasing", admin_work: "Admin work", other: "Other",
};

/** Actions the browser may run on Confirm. Anything else in a proposal is refused by the panel. */
export const ASK_AI_ACTIONS = ["calendar_event_add", "resident_appointment_add", "resident_compliance_date", "task_add_self", "task_add_note", "task_mark_done", "task_extension", "calendar_event_cancel", "calendar_event_move"] as const;

export const isDateString = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + "T00:00:00Z"));
export const isTimeString = (s: unknown): s is string => typeof s === "string" && /^([01]?\d|2[0-3]):[0-5]\d$/.test(s);

function laParts(ms: number) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: PACIFIC, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
  const o: Record<string, number> = {};
  for (const p of f.formatToParts(new Date(ms))) if (p.type !== "literal") o[p.type] = Number(p.value);
  return { y: o.year, mo: o.month, d: o.day, h: o.hour, mi: o.minute };
}

/** A Pacific wall-clock date + time as a UTC instant (ISO). Handles daylight saving. */
export function pacificInstant(date: string, time: string): string | null {
  if (!isDateString(date) || !isTimeString(time)) return null;
  const [y, mo, d] = date.split("-").map(Number);
  const [h, mi] = time.split(":").map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  let guess = wall;
  for (let i = 0; i < 3; i += 1) {
    const p = laParts(guess);
    const diff = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi) - wall;
    if (diff === 0) break;
    guess -= diff;
  }
  return new Date(guess).toISOString();
}

/** Today's date and clock time in Pacific, for the prompt and for "is this date in the past". */
export function pacificNow(now: Date = new Date()) {
  const p = laParts(now.getTime());
  const pad = (n: number) => String(n).padStart(2, "0");
  const date = `${p.y}-${pad(p.mo)}-${pad(p.d)}`;
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: PACIFIC, weekday: "long" }).format(now);
  return { date, time: `${pad(p.h)}:${pad(p.mi)}`, weekday };
}

export function prettyWhen(date: string, start: string, end: string): string {
  const d = new Date(date + "T12:00:00Z");
  const day = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "short", day: "numeric" }).format(d);
  const t = (s: string) => {
    const [h, m] = s.split(":").map(Number);
    return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
  };
  return `${day}, ${t(start)} to ${t(end)} (Pacific time)`;
}

export type Person = { user_id: string; name: string; role?: string | null };

/** Match a typed name against the people the caller may invite. One match, none, or several (the model must then ask). */
export function matchPerson(people: Person[], typed: string): { status: "one"; person: Person } | { status: "none" } | { status: "many"; options: Person[] } {
  const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  const q = norm(typed);
  if (!q) return { status: "none" };
  const words = q.split(" ");
  const hits = people.filter((p) => {
    const n = norm(p.name || "");
    const parts = n.split(" ");
    return words.every((w) => parts.some((x) => x === w || (w.length >= 3 && x.startsWith(w))));
  });
  const exact = hits.filter((p) => norm(p.name) === q);
  const pool = exact.length === 1 ? exact : hits;
  if (pool.length === 1) return { status: "one", person: pool[0] };
  if (pool.length === 0) return { status: "none" };
  return { status: "many", options: pool.slice(0, 6) };
}

export type CalendarInput = {
  title?: unknown; kind?: unknown; date?: unknown; start_time?: unknown; end_time?: unknown; notes?: unknown; with_people?: unknown;
};

/**
 * Builds the proposal card for "add an event to my calendar". Returns either { error } for the model to relay, or
 * { proposal } the panel shows. `invitees` are the people already resolved by the caller of this function.
 */
export function buildCalendarProposal(input: CalendarInput, invitees: Person[], now: Date = new Date()) {
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title || title.length > 200) return { error: "Give the event a short title (up to 200 characters)." };
  const kind = (CALENDAR_KINDS as readonly string[]).includes(String(input.kind)) ? String(input.kind) : "meeting";
  const date = input.date, start = input.start_time, end = input.end_time;
  if (!isDateString(date)) return { error: "I need the date as YYYY-MM-DD. Ask the person which day." };
  if (!isTimeString(start) || !isTimeString(end)) return { error: "I need a start and an end time (24-hour HH:MM, Pacific). Ask the person." };
  const startIso = pacificInstant(date, start), endIso = pacificInstant(date, end);
  if (!startIso || !endIso || Date.parse(endIso) <= Date.parse(startIso)) return { error: "The end time must be after the start time on the same day." };
  const today = pacificNow(now).date;
  if (date < today) return { error: `That date (${date}) is in the past. Today is ${today}. Ask the person which day they mean.` };
  const notes = typeof input.notes === "string" && input.notes.trim() ? input.notes.trim().slice(0, 4000) : null;
  const args = {
    p_id: null, p_kind: kind, p_title: title, p_facility_id: null, p_resident_id: null,
    p_starts_at: startIso, p_ends_at: endIso, p_notes: notes, p_people: null, p_add_tasks: false,
    p_location_type: null, p_location_name: null, p_location_address: null, p_location_facility_id: null,
    p_other_reason: kind === "other" ? title.slice(0, 200) : null,
    p_invites: invitees.length ? invitees.map((p) => p.user_id) : null,
  };
  const lines = [
    `What: ${title} (${KIND_LABEL[kind]})`,
    `When: ${prettyWhen(date, start, end)}`,
    "On: your own calendar",
  ];
  if (invitees.length) lines.push(`Ask to join: ${invitees.map((p) => p.name).join(", ")} (they get a request to accept or decline)`);
  if (notes) lines.push(`Notes: ${notes}`);
  return {
    proposal: {
      type: "proposal" as const,
      action: "calendar_event_add" as const,
      heading: "Add this to your calendar?",
      lines,
      args,
      audit: { title, kind, date, start, end, invited: invitees.map((p) => p.user_id) },
    },
  };
}
