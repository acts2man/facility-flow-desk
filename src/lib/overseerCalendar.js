// Overseer calendar (Phase A): the pure rules behind the calendar screens. No browser, no database.
//
// The calendar is a VIEW of the CRM. calendar_read() (migration 20261223093700) returns every item already shaped: walkthrough
// visits, duties, tasks, appointments, birthdays, licensing visits, days out, cover, holidays, and the activities and meetings
// stored in calendar_entry. This file only decides where an item is drawn, how it is labelled and what a form sends.
//
// Dates are 'YYYY-MM-DD' strings in Pacific time (todayLA() / laDateOf() in dateLA.js). Date arithmetic is done on those strings
// with UTC Date objects, which never shift a calendar day.
import { laDateOf } from "@/lib/dateLA";

export const CALENDAR_PATH = "/my-calendar";
export const CALENDAR_PAGE = "calendar";
export const CALENDAR_OVERSEER_ROLE = "home_overseer";
/** The database's overseer__is_leadership(): these seats see every overseer's calendar and may add to it. */
export const CALENDAR_LEADERSHIP_ROLES = Object.freeze(["executive_director", "app_manager", "home_director", "compliance_manager"]);
/** Placement and office seats (owner decision 2026-12-24): same calendar, their own group. Office = office manager, accounting, resident services. */
export const CALENDAR_PLACEMENT_ROLES = Object.freeze(["placement_agent"]);
export const CALENDAR_OFFICE_ROLES = Object.freeze(["office_manager", "accounting_manager", "resident_services_coordinator"]);
/** Executives see EVERY calendar and choose the view (the database's calendar__is_exec). */
export const CALENDAR_EXEC_ROLES = Object.freeze(["executive_director", "app_manager"]);
export const CALENDAR_ROLES = Object.freeze([CALENDAR_OVERSEER_ROLE, ...CALENDAR_PLACEMENT_ROLES, ...CALENDAR_OFFICE_ROLES, ...CALENDAR_LEADERSHIP_ROLES]);

export const isCalendarLeadership = (role) => CALENDAR_LEADERSHIP_ROLES.includes(role);
export const isCalendarExec = (role) => CALENDAR_EXEC_ROLES.includes(role);
/** Placement and office seats: no page switch, they open it from the day it ships. */
export const isCalendarStaffSeat = (role) => CALENDAR_PLACEMENT_ROLES.includes(role) || CALENDAR_OFFICE_ROLES.includes(role);

/** The group a person's calendar belongs to, the same names calendar__group_of() uses. */
export function calendarGroupOf(role) {
  if (role === CALENDAR_OVERSEER_ROLE) return "overseer";
  if (CALENDAR_PLACEMENT_ROLES.includes(role)) return "placement";
  if (CALENDAR_OFFICE_ROLES.includes(role)) return "office";
  if (isCalendarExec(role)) return "executive";
  if (isCalendarLeadership(role)) return "leadership";
  return null;
}
export const GROUP_LABELS = Object.freeze({ overseer: "Overseers", placement: "Placement", office: "Office", executive: "Executives" });
/** The views an executive can pick, in order: Mine, Everyone, then one per group. */
export const EXEC_VIEWS = Object.freeze([
  { id: "all", label: "Everyone" },
  { id: "overseer", label: "Overseers" },
  { id: "placement", label: "Placement" },
  { id: "office", label: "Office" },
]);

/** What a person may block out their own calendar for (the database's calendar_block.reason). */
export const BLOCK_REASONS = Object.freeze([
  { id: "vacation", label: "Vacation" },
  { id: "sick", label: "Out sick" },
  { id: "personal", label: "Personal day" },
  { id: "other", label: "Other" },
]);
/** Why a block-out form cannot be saved yet, or null. */
export function blockOutProblem({ from, to, reason }) {
  if (!isDateString(from) || !isDateString(to)) return "Pick the first and last day.";
  if (to < from) return "The last day cannot be before the first day.";
  if (daysBetween(from, to) > 365) return "A block-out can be at most a year.";
  if (!BLOCK_REASONS.some((r) => r.id === reason)) return "Pick a reason.";
  return null;
}

export const canViewOverseerCalendar = (role) => CALENDAR_ROLES.includes(role);

/**
 * The switch overseer_rule 'page_open.calendar': "false" (shipped), "test" (only the test login, the overseer marked
 * exclude_from_task_assignment), "true" (every overseer). Anything else reads as "off".
 */
export function calendarSwitch(rules) {
  if (!rules || typeof rules !== "object") return "off";
  const flat = rules[`page_open.${CALENDAR_PAGE}`];
  const nested = rules.page_open && typeof rules.page_open === "object" ? rules.page_open[CALENDAR_PAGE] : undefined;
  const v = flat !== undefined ? flat : nested;
  if (v === true || v === "true") return "on";
  if (v === "test") return "test";
  return "off";
}

/** Is the calendar open for this person? Leadership always (they test it first); an overseer only by the switch. */
export function calendarOpenFor({ role, rules, user } = {}) {
  if (isCalendarLeadership(role) || isCalendarStaffSeat(role)) return true;
  if (role !== CALENDAR_OVERSEER_ROLE) return false;
  const s = calendarSwitch(rules);
  if (s === "on") return true;
  return s === "test" && user?.exclude_from_task_assignment === true;
}

// ── dates ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
const DAY_MS = 86400000;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAYS_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function isDateString(s) {
  return typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
}
function toUtc(s) { return new Date(`${s}T00:00:00Z`); }
function fromUtc(d) {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}
export function addDays(s, n) { return fromUtc(new Date(toUtc(s).getTime() + n * DAY_MS)); }
export function weekday(s) { return toUtc(s).getUTCDay(); }
export function daysBetween(a, b) { return Math.round((toUtc(b) - toUtc(a)) / DAY_MS); }
/** Monday of the week holding `s` (the CRM's weeks run Monday to Sunday). */
export function weekStart(s) { return addDays(s, -((weekday(s) + 6) % 7)); }
export function monthStart(s) { return `${s.slice(0, 7)}-01`; }
export function addMonths(s, n) {
  const d = toUtc(monthStart(s));
  d.setUTCMonth(d.getUTCMonth() + n);
  return fromUtc(d);
}
export function daysOf(from, to) {
  const out = [];
  for (let s = from; s <= to; s = addDays(s, 1)) out.push(s);
  return out;
}

export const VIEWS = Object.freeze(["day", "week", "month"]);

/** The dates a view shows. Month = whole Monday-to-Sunday weeks around the month (at most 42 days, inside the 62-day read limit). */
export function rangeFor(view, anchor) {
  if (view === "day") return { from: anchor, to: anchor };
  if (view === "week") { const f = weekStart(anchor); return { from: f, to: addDays(f, 6) }; }
  const first = monthStart(anchor);
  const last = addDays(addMonths(first, 1), -1);
  const from = weekStart(first);
  const to = addDays(weekStart(last), 6);
  return { from, to };
}

/** Today / back / forward, as Google's calendar does: a day, a week or a month at a time. */
export function stepAnchor(view, anchor, dir) {
  if (view === "day") return addDays(anchor, dir);
  if (view === "week") return addDays(anchor, 7 * dir);
  return addMonths(anchor, dir);
}

export function formatDateLong(s) {
  const d = toUtc(s);
  return `${WEEKDAYS_LONG[d.getUTCDay()]}, ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}
export function formatDateShort(s) {
  const d = toUtc(s);
  return `${WEEKDAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}
export function weekdayShort(s) { return WEEKDAYS[weekday(s)]; }
export function dayOfMonth(s) { return toUtc(s).getUTCDate(); }

export function titleFor(view, anchor) {
  if (view === "day") return `${formatDateLong(anchor)}, ${anchor.slice(0, 4)}`;
  if (view === "week") {
    const { from, to } = rangeFor("week", anchor);
    const a = toUtc(from); const b = toUtc(to);
    const left = `${MONTHS[a.getUTCMonth()]} ${a.getUTCDate()}`;
    const right = a.getUTCMonth() === b.getUTCMonth() ? `${b.getUTCDate()}` : `${MONTHS[b.getUTCMonth()]} ${b.getUTCDate()}`;
    return `${left} – ${right}, ${b.getUTCFullYear()}`;
  }
  const d = toUtc(anchor);
  return `${MONTHS_LONG[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** Mon-Fri of the week holding `s` (Kristine's weekday strip). */
export function workWeek(s) {
  const m = weekStart(s);
  return [0, 1, 2, 3, 4].map((i) => addDays(m, i));
}

// ── Pacific times ─────────────────────────────────────────────────────────────────────────────────────────────────────
const LA = "America/Los_Angeles";
function laParts(ms) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: LA, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).formatToParts(new Date(ms));
  const get = (t) => Number(parts.find((p) => p.type === t)?.value);
  return { y: get("year"), mo: get("month"), d: get("day"), h: get("hour") % 24, mi: get("minute") };
}

/** A Pacific wall-clock date + "HH:MM" as an ISO instant (daylight saving handled by the browser's time-zone data). */
export function pacificInstant(date, time) {
  if (!isDateString(date) || !/^\d{1,2}:\d{2}$/.test(String(time || ""))) return null;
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

/** "HH:MM" (24h) in Pacific time for an instant. */
export function pacificTime(instant) {
  const ms = new Date(instant).getTime();
  if (Number.isNaN(ms)) return null;
  const p = laParts(ms);
  return `${String(p.h).padStart(2, "0")}:${String(p.mi).padStart(2, "0")}`;
}
export function minutesOf(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ""));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}
/** "09:30" -> "9:30 AM". */
export function formatTime(hhmm) {
  const t = minutesOf(hhmm);
  if (t == null) return "";
  const h = Math.floor(t / 60); const mi = t % 60;
  const ap = h >= 12 ? "PM" : "AM";
  return `${((h + 11) % 12) + 1}:${String(mi).padStart(2, "0")} ${ap}`;
}
export function formatHour(h) { return `${((h + 11) % 12) + 1} ${h >= 12 ? "PM" : "AM"}`; }

// ── items ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Activity kinds an overseer (or Leadership) adds by hand; the same list as calendar_entry's CHECK. */
export const ENTRY_KINDS = Object.freeze([
  { id: "resident_visit", label: "Resident visit" },
  { id: "caregiver_training", label: "Caregiver training" },
  { id: "doctor_appointment", label: "Doctor's appointment" },
  { id: "doctor_call", label: "Doctor call" },
  { id: "meeting", label: "Meeting" },
  { id: "purchasing", label: "Purchasing" },
  { id: "admin_work", label: "Admin work" },
  { id: "other", label: "Other" },
]);
export const entryKindLabel = (id) => ENTRY_KINDS.find((k) => k.id === id)?.label || "Activity";

/**
 * Where an activity takes place (Kristine, 2026-12-23). The same five types the database allows
 * (calendar_entry_location_check). A care home picked from the list carries its facility id; the database fills its name and
 * address from the home itself.
 */
export const LOCATION_TYPES = Object.freeze([
  { id: "care_home", label: "Care home" },
  { id: "hospital", label: "Hospital" },
  { id: "emergency_room", label: "Emergency room" },
  { id: "doctor_office", label: "Doctor's office" },
  { id: "other", label: "Other place" },
]);
export const locationTypeLabel = (id) => LOCATION_TYPES.find((t) => t.id === id)?.label || "";

/** The place type a kind usually happens at, offered when the person picks the kind (they can change it). */
export function defaultLocationType(kind, facilityId) {
  if (kind === "doctor_appointment") return "doctor_office";
  if (kind === "resident_visit" || kind === "caregiver_training") return facilityId ? "care_home" : "";
  return "";
}

/** One line for a place: "Mercy Hospital, 9 Hill Rd". */
export function locationText(loc) {
  if (!loc) return "";
  return [String(loc.name || "").trim(), String(loc.address || "").trim()].filter(Boolean).join(", ");
}

/** A map search link for a place (opens in a new tab), or null when there is nothing to look up. */
export function mapsUrl(loc) {
  const q = String(loc?.address || "").trim() || String(loc?.name || "").trim();
  return q ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}` : null;
}

/** Kristine's four tags: what put the item on the calendar. */
export const TAGS = Object.freeze({ AUTO: "Auto-logged", MANUAL: "Manual", REMINDER: "Reminder", ASSIGNED: "Assigned", REQUEST: "Request" });
export function itemTag(item) {
  if (!item) return null;
  switch (item.source) {
    case "walkthrough": return TAGS.AUTO;
    case "duty": return item.state === "done" ? TAGS.AUTO : TAGS.REMINDER;
    case "entry":
      if (item.my_response === "invited") return TAGS.REQUEST;
      return item.added_by_leadership ? TAGS.ASSIGNED : TAGS.MANUAL;
    case "task": return TAGS.ASSIGNED;
    default: return TAGS.REMINDER;
  }
}

/** Colour family per item (Tailwind classes for the block and a dot). */
const STYLES = {
  walkthrough: { block: "bg-emerald-50 border-emerald-500 text-emerald-900", dot: "bg-emerald-500" },
  duty: { block: "bg-sky-50 border-sky-500 text-sky-900", dot: "bg-sky-500" },
  duty_late: { block: "bg-red-50 border-red-500 text-red-900", dot: "bg-red-500" },
  done: { block: "bg-slate-50 border-slate-300 text-slate-500", dot: "bg-slate-400" },
  task: { block: "bg-amber-50 border-amber-500 text-amber-900", dot: "bg-amber-500" },
  task_late: { block: "bg-red-50 border-red-500 text-red-900", dot: "bg-red-500" },
  entry: { block: "bg-violet-50 border-violet-500 text-violet-900", dot: "bg-violet-500" },
  meeting: { block: "bg-indigo-50 border-indigo-500 text-indigo-900", dot: "bg-indigo-500" },
  request: { block: "bg-white border-dashed border-sky-500 text-sky-900", dot: "bg-sky-400" },
  appointment: { block: "bg-teal-50 border-teal-500 text-teal-900", dot: "bg-teal-500" },
  birthday: { block: "bg-pink-50 border-pink-400 text-pink-900", dot: "bg-pink-400" },
  licensing_visit: { block: "bg-orange-50 border-orange-500 text-orange-900", dot: "bg-orange-500" },
  away: { block: "bg-slate-100 border-slate-400 text-slate-700", dot: "bg-slate-400" },
  holiday: { block: "bg-slate-100 border-slate-400 text-slate-700", dot: "bg-slate-400" },
};
export function itemStyle(item) {
  if (!item) return STYLES.entry;
  const s = item.source;
  if (s === "walkthrough") return STYLES.walkthrough;
  if (s === "duty") return item.state === "done" ? STYLES.done : item.state === "late" ? STYLES.duty_late : STYLES.duty;
  if (s === "task") return item.state === "done" ? STYLES.done : item.state === "late" ? STYLES.task_late : STYLES.task;
  if (s === "entry") {
    if (item.my_response === "invited") return STYLES.request;
    return item.kind === "meeting" ? STYLES.meeting : STYLES.entry;
  }
  if (s === "appointment") return STYLES.appointment;
  if (s === "birthday") return STYLES.birthday;
  if (s === "licensing_visit") return STYLES.licensing_visit;
  if (s === "time_off" || s === "cover") return STYLES.away;
  return STYLES.holiday;
}

/** Where an item sits on the time grid: { timed, start, end } in minutes from midnight (Pacific), or { timed: false }. */
export function itemSlot(item) {
  if (!item || item.all_day) return { timed: false };
  if (item.starts_at && item.ends_at) {
    const start = minutesOf(pacificTime(item.starts_at));
    let end = minutesOf(pacificTime(item.ends_at));
    if (start == null) return { timed: false };
    if (end == null || laDateOf(item.ends_at) !== (item.date || laDateOf(item.starts_at)) || end <= start) end = Math.min(24 * 60, start + 30);
    return { timed: true, start, end: Math.max(end, start + 15) };
  }
  const start = minutesOf(item.time);
  if (start == null) return { timed: false };
  const end = minutesOf(item.end_time);
  return { timed: true, start, end: end != null && end > start ? end : start + 60 };
}

export function itemTimeLabel(item) {
  const slot = itemSlot(item);
  if (!slot.timed) return item?.end_date && item.end_date !== item.date ? `${formatDateShort(item.date)} – ${formatDateShort(item.end_date)}` : "All day";
  const f = (m) => formatTime(`${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`);
  if (item.source === "walkthrough" && item.in_progress) return `${f(slot.start)} – now`;
  return `${f(slot.start)} – ${f(slot.end)}`;
}

export function homeText(home) {
  if (!home || !home.facility_id) return "";
  const name = String(home.home_name || home.name || "").replace(/^#\d+\s*/, "").trim();
  return home.home_number ? `Home #${home.home_number}${name ? ` ${name}` : ""}` : name;
}

/** Items per date. An all-day item with an end_date (days out, cover) is drawn on every day of its span inside the range. */
export function itemsByDate(items, from, to) {
  const out = {};
  for (const d of daysOf(from, to)) out[d] = [];
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || !it.date) continue;
    const last = it.end_date && it.end_date > it.date ? it.end_date : it.date;
    for (let d = it.date < from ? from : it.date; d <= last && d <= to; d = addDays(d, 1)) {
      if (out[d]) out[d].push(it);
    }
  }
  for (const d of Object.keys(out)) out[d].sort(compareItems);
  return out;
}

const SOURCE_ORDER = { holiday: 0, time_off: 1, cover: 2, duty: 3, birthday: 4, task: 5 };
export function compareItems(a, b) {
  const sa = itemSlot(a); const sb = itemSlot(b);
  if (sa.timed !== sb.timed) return sa.timed ? 1 : -1;
  if (sa.timed) return sa.start - sb.start || sa.end - sb.end || String(a.title).localeCompare(String(b.title));
  return (SOURCE_ORDER[a.source] ?? 9) - (SOURCE_ORDER[b.source] ?? 9) || String(a.title).localeCompare(String(b.title));
}

/** Side-by-side columns for overlapping timed items in one day column: [{ item, start, end, col, cols }]. */
export function layoutTimed(items) {
  const timed = (Array.isArray(items) ? items : [])
    .map((item) => ({ item, ...itemSlot(item) }))
    .filter((x) => x.timed)
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const out = [];
  let cluster = []; let clusterEnd = -1;
  const flush = () => {
    const colsEnd = [];
    for (const x of cluster) {
      let c = colsEnd.findIndex((e) => e <= x.start);
      if (c === -1) { c = colsEnd.length; colsEnd.push(x.end); } else colsEnd[c] = x.end;
      x.col = c;
    }
    for (const x of cluster) out.push({ item: x.item, start: x.start, end: x.end, col: x.col, cols: colsEnd.length });
    cluster = []; clusterEnd = -1;
  };
  for (const x of timed) {
    if (cluster.length && x.start >= clusterEnd) flush();
    cluster.push(x); clusterEnd = Math.max(clusterEnd, x.end);
  }
  if (cluster.length) flush();
  return out;
}

/** Hours the time grid shows: 7 AM to 7 PM, widened to fit anything earlier or later. */
export function gridHours(items) {
  let first = 7; let last = 19;
  for (const x of layoutTimed(items)) {
    first = Math.min(first, Math.floor(x.start / 60));
    last = Math.max(last, Math.ceil(x.end / 60));
  }
  return { first: Math.max(0, first), last: Math.min(24, last) };
}

/** The "Connected CRM records" panel: what the CRM holds for this item, each with a link where one exists. */
export function connectedRecords(item) {
  if (!item) return [];
  const out = [];
  if (item.source === "walkthrough") {
    const status = item.status === "submitted" ? "submitted" : item.status === "draft" ? "not submitted yet" : item.status;
    out.push({ key: "wt", label: `Walkthrough (${status})`, to: item.link });
    out.push({ key: "photo", label: `Arrival photo ${item.arrival_photo ? "taken" : "not taken"} · departure photo ${item.departure_photo ? "taken" : "not taken"}` });
    if (item.minutes != null) {
      out.push({ key: "min", label: `${item.minutes} min on site${item.allowed_minutes ? ` of ${item.allowed_minutes} allowed` : ""}${item.over ? " (over time)" : ""}${item.pause_minutes ? ` · ${item.pause_minutes} min paused` : ""}` });
    }
    if (item.arrival_location) out.push({ key: "loc", label: `Location at arrival: ${item.arrival_location === "ok" || item.arrival_location === "saved" ? "saved" : String(item.arrival_location).replace(/_/g, " ")}` });
    if (item.home?.facility_id) out.push({ key: "home", label: `${homeText(item.home)} history`, to: `/care-home?facility_id=${item.home.facility_id}` });
  }
  if (item.source === "entry") {
    if (item.resident_id) out.push({ key: "res", label: `${item.resident_name || "Resident"}'s account`, to: `/residents/${item.resident_id}` });
    if (item.resident_note_id) out.push({ key: "note", label: "Note on the resident's account", to: `/residents/${item.resident_id}?tab=notes` });
    if (item.followup?.task_id) out.push({ key: "fu", label: `Follow-up task: ${item.followup.title} (due ${formatDateShort(item.followup.due_date)})`, to: `/tasks?task=${item.followup.task_id}` });
    if (item.queue_task_id) out.push({ key: "q", label: "In the task queue", to: `/tasks?task=${item.queue_task_id}` });
    if (item.checked_in_at) out.push({ key: "in", label: `Checked in ${formatTime(pacificTime(item.checked_in_at))}${item.check_in_result === "saved" ? " (location saved)" : " (no location)"}` });
    if (item.checked_out_at) out.push({ key: "out", label: `Checked out ${formatTime(pacificTime(item.checked_out_at))}` });
    if (item.home?.facility_id) out.push({ key: "home", label: homeText(item.home), to: `/care-home?facility_id=${item.home.facility_id}` });
  }
  if (item.source === "task") out.push({ key: "task", label: `Task (${String(item.status || "").replace(/_/g, " ")})`, to: item.link });
  if (item.source === "appointment") {
    out.push({ key: "appt", label: `${item.resident_name || "Resident"}'s appointments`, to: item.link });
    if (item.destination) out.push({ key: "dest", label: `Where: ${item.destination}` });
    if (item.purpose) out.push({ key: "purp", label: `Why: ${item.purpose}` });
  }
  if (item.source === "duty" && item.link) out.push({ key: "duty", label: `Open the ${String(item.title).toLowerCase()}`, to: item.link });
  if (item.source === "licensing_visit") out.push({ key: "lic", label: `Licensing visit record${item.cited ? " (cited)" : ""}`, to: item.link });
  return out;
}

// ── forms ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Same rules as calendar_entry_save, so the person sees the problem before anything is sent. Returns an error sentence or null. */
export function validateEntry(form) {
  const f = form || {};
  if (!ENTRY_KINDS.some((k) => k.id === f.kind)) return "Pick what kind of activity this is.";
  const title = String(f.title || "").trim();
  if (!title || title.length > 200) return "Give it a short title (up to 200 characters).";
  if (String(f.notes || "").length > 4000) return "Notes can be up to 4,000 characters.";
  if (!isDateString(f.date)) return "Pick a date.";
  const s = minutesOf(f.start); const e = minutesOf(f.end);
  if (s == null || e == null || e <= s) return "The end time must be after the start time, on the same day.";
  if (f.kind === "resident_visit" && !f.residentId) return "Pick the resident you are visiting.";
  if (f.kind === "other") {
    const r = String(f.otherReason || "").trim();
    if (!r) return "Say what it is for (the reason box under \"What is it?\").";
    if (r.length > 200) return "Keep the reason to 200 characters.";
  }
  if (f.locationType) {
    if (!LOCATION_TYPES.some((t) => t.id === f.locationType)) return "Pick where it is.";
    const hasHome = f.locationType === "care_home" && f.locationFacilityId;
    if (!hasHome && !String(f.locationName || "").trim() && !String(f.locationAddress || "").trim()) return "Give the place a name or an address.";
    if (String(f.locationName || "").length > 200) return "Keep the place name to 200 characters.";
    if (String(f.locationAddress || "").length > 300) return "Keep the address to 300 characters.";
  }
  if (f.residentId && !f.facilityId) return "Pick the home first, then the resident.";
  return null;
}

/**
 * Double-booking check (owner 2026-12-22: warn, never block). What already fills a person's time on that day: her own activities
 * and meetings and her walkthrough visits that overlap the new start-end, and a day off. Tasks, duties, birthdays, holidays and
 * resident appointments do not count (they are reminders, not her time). The entry being changed is skipped.
 * Returns [{ userId, item }] in time order.
 */
export function findConflicts(items, { date, start, end, peopleIds = [], entryId = null } = {}) {
  const s = minutesOf(start); const e = minutesOf(end);
  if (!isDateString(date) || s == null || e == null || e <= s) return [];
  const who = new Set((peopleIds || []).filter(Boolean));
  const out = [];
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || !who.has(it.user_id)) continue;
    if (it.source === "time_off") {
      const last = it.end_date && it.end_date > it.date ? it.end_date : it.date;
      if (it.date <= date && date <= last) out.push({ userId: it.user_id, item: it });
      continue;
    }
    if (it.source !== "entry" && it.source !== "walkthrough") continue;
    if (it.source === "entry" && entryId && it.entry_id === entryId) continue;
    if (it.date !== date) continue;
    const slot = itemSlot(it);
    if (slot.timed && slot.start < e && s < slot.end) out.push({ userId: it.user_id, item: it });
  }
  return out.sort((a, b) => (itemSlot(a.item).start ?? -1) - (itemSlot(b.item).start ?? -1));
}

/** The pop-up's heading: "You are already scheduled", "Kristine Griffis is already scheduled", or two or more names. */
export function conflictHeading(conflicts, me, nameOf = () => "") {
  const ids = [...new Set((conflicts || []).map((c) => c.userId))];
  if (!ids.length) return "";
  if (ids.length === 1) return ids[0] === me ? "You are already scheduled at this time" : `${nameOf(ids[0]) || "This person"} is already scheduled at this time`;
  const names = ids.map((id) => (id === me ? "You" : nameOf(id) || "Someone"));
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} are already scheduled at this time`;
}

/** The arguments calendar_entry_save takes. */
export function entrySaveArgs(form, { id = null, people = null, addTasks = false, invites = null } = {}) {
  const lt = form.locationType || null;
  const homePlace = lt === "care_home" && form.locationFacilityId ? form.locationFacilityId : null;
  return {
    p_id: id,
    p_kind: form.kind,
    p_title: String(form.title || "").trim(),
    p_facility_id: form.facilityId || null,
    p_resident_id: form.residentId || null,
    p_starts_at: pacificInstant(form.date, form.start),
    p_ends_at: pacificInstant(form.date, form.end),
    p_notes: String(form.notes || "").trim() || null,
    p_people: people,
    p_add_tasks: !!addTasks,
    p_location_type: lt,
    p_location_name: lt && !homePlace ? String(form.locationName || "").trim() || null : null,
    p_location_address: lt && !homePlace ? String(form.locationAddress || "").trim() || null : null,
    p_location_facility_id: homePlace,
    p_other_reason: form.kind === "other" ? String(form.otherReason || "").trim() || null : null,
    // null = leave the list as it is; [] = nobody asked; a list = exactly these people asked.
    p_invites: Array.isArray(invites) ? invites : null,
  };
}

/** A form filled from a saved entry (Edit). */
export function formFromEntry(item) {
  return {
    kind: item.kind,
    title: item.title || "",
    facilityId: item.home?.facility_id || "",
    residentId: item.resident_id || "",
    date: item.date,
    start: pacificTime(item.starts_at) || "09:00",
    end: pacificTime(item.ends_at) || "10:00",
    notes: item.notes || "",
    otherReason: item.other_reason || "",
    locationType: item.location?.type || "",
    locationName: item.location?.facility_id ? "" : item.location?.name || "",
    locationAddress: item.location?.facility_id ? "" : item.location?.address || "",
    locationFacilityId: item.location?.facility_id || "",
  };
}

/** The people asked to join a saved entry (invited, accepted after an invite, or declined): their user ids. */
export function invitedIds(item) {
  return (item?.people || []).filter((p) => p.invited).map((p) => p.user_id);
}

/** "Waiting", "Accepted", "Declined" for a person on an entry. */
export function responseLabel(person) {
  if (!person?.invited) return "";
  if (person.response === "accepted") return "Accepted";
  if (person.response === "declined") return "Declined";
  return "Waiting for an answer";
}

/**
 * Moving a task on the calendar ("Show on another day"): it changes only the day the task shows on her calendar, never its due
 * date. A day after the due date is allowed but the task stays late; to really get more time she asks on the task.
 */
export function taskPlanNote(dueDate, planDate) {
  if (!isDateString(planDate) || !isDateString(dueDate)) return "";
  if (planDate > dueDate) return `That is after the due date (${formatDateLong(dueDate)}). The task stays late until it is done; to get more time, ask on the task.`;
  return "";
}

/** Title the form suggests until the person types their own. */
export function suggestedTitle(kind, residentName) {
  if (kind === "resident_visit") return residentName ? `Visit ${residentName}` : "Resident visit";
  if (kind === "doctor_appointment") return residentName ? `${residentName}: doctor's appointment` : "Doctor's appointment";
  return entryKindLabel(kind);
}

/**
 * The note offered for the resident's account after a resident visit is saved ("Do you want me to add this note?").
 * e.g. "Kristine Griffis is scheduled to visit Sally on Monday, Dec 22 at 9:00 AM."
 */
export function visitNoteText({ who, residentName, date, start }) {
  const first = String(residentName || "").trim().split(/\s+/)[0] || "the resident";
  const person = String(who || "").trim() || "The Administrator Overseer";
  return `${person} is scheduled to visit ${first} on ${formatDateLong(date)} at ${formatTime(start)}.`;
}

/**
 * The resident note type this seat writes: a care note when the seat may write one (an overseer always does), else its first
 * type. `allowed` is NOTE_TYPE_MATRIX[role] from permissions.js (passed in: permissions.js imports this file).
 */
export function visitNoteType(allowed) {
  allowed = Array.isArray(allowed) ? allowed : [];
  if (allowed.includes("care")) return "care";
  return allowed[0] || null;
}

/** A person's colour in the Team view (stable by position). */
const PERSON_COLORS = ["bg-emerald-500", "bg-sky-500", "bg-violet-500", "bg-amber-500", "bg-rose-500", "bg-teal-500", "bg-indigo-500", "bg-orange-500"];
export function personColor(i) { return PERSON_COLORS[((i % PERSON_COLORS.length) + PERSON_COLORS.length) % PERSON_COLORS.length]; }
export function initials(name) {
  return String(name || "").trim().split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "?";
}

/** Default check-in: allowed only on the day, on her own calendar, for something she added or was given. */
export function canCheckIn(item, today) {
  return !!item && item.source === "entry" && item.can_check_in && item.date === today && !item.checked_out_at;
}
