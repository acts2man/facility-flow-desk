// Tentative bed hold on a lead (lead pipeline build 2) — pure helpers.
//
// A lead may name a target room (lead.target_room_id), optionally a bed in it
// (lead.target_bed_id; NULL = room-only hold), and an expected move-in date
// (lead.expected_move_in_date). The bed may still be occupied by someone
// getting ready to move out.
//
// A tentative hold is a NOTE ON THE LEAD and nothing else. It never creates an
// Assignment, never writes Bed.status, and never feeds occupancy counts,
// billing, bookable openings (src/lib/bookableOpenings.js) or the room
// Mismatch flag (src/lib/roomType.js). This module only READS lead rows and
// turns them into display data for the Vacancy Tracker. The one write path is
// saveTentativeHold() in src/lib/tentativeHoldData.js (Lead.update only).
//
// Shown while the lead is open; hidden when lead.status is 'placed' or
// 'closed_lost' (derived here, never stored).
//
// Database twin: supabase/migrations/20261012133304_lead_tentative_hold.sql
// (CHECKs + lead_tentative_hold_validate + lead_tentative_hold_audit).

/** Lead statuses whose holds are hidden from the Vacancy Tracker. */
export const HOLD_HIDDEN_STATUSES = new Set(["placed", "closed_lost"]);

/**
 * Light sky blue + dashed border. Deliberately unlike the cyan "Reserved"
 * (#00ffff in src/lib/bedStatusColor.js), which is a real reserved Assignment.
 */
export const TENTATIVE_STYLE = {
  background: "#e0f2fe", // sky-100
  border: "#0284c7",     // sky-600, drawn dashed
  text: "#075985",       // sky-800
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** 'YYYY-MM-DD' -> 'Nov 3'. Parsed as a plain calendar date (no timezone shift). */
export function shortDate(ymd) {
  const m = typeof ymd === "string" ? ymd.match(/^(\d{4})-(\d{2})-(\d{2})/) : null;
  if (!m) return null;
  const month = MONTHS[Number(m[2]) - 1];
  return month ? `${month} ${Number(m[3])}` : null;
}

export function leadName(lead) {
  return `${lead?.first_name || ""} ${lead?.last_name || ""}`.trim() || "Unnamed lead";
}

/** Does this lead carry a hold the Vacancy Tracker should show? */
export function isHoldShown(lead) {
  if (!lead || !lead.target_room_id) return false;
  return !HOLD_HIDDEN_STATUSES.has(lead.status);
}

/**
 * Overdue = expected date has passed (strictly before today, Pacific) and the
 * lead is still open. `today` is todayLA() from src/lib/dateLA.js.
 */
export function isHoldOverdue(lead, today) {
  if (!isHoldShown(lead) || !lead.expected_move_in_date || !today) return false;
  return String(lead.expected_move_in_date).slice(0, 10) < today;
}

/** Display record for one hold. */
export function toHold(lead, today) {
  const date = lead.expected_move_in_date ? String(lead.expected_move_in_date).slice(0, 10) : null;
  return {
    leadId: lead.id,
    name: leadName(lead),
    roomId: lead.target_room_id,
    bedId: lead.target_bed_id || null,
    date,
    dateLabel: shortDate(date) || "date not set",
    overdue: isHoldOverdue(lead, today),
  };
}

/**
 * Index the shown holds for the Vacancy Tracker.
 *   byBed:  bedId  -> holds[] (bed holds)
 *   byRoom: roomId -> holds[] (room-only holds)
 * Sorted by expected date (unset last), then name, so the display is stable.
 */
export function indexTentativeHolds(leads, today) {
  const byBed = new Map();
  const byRoom = new Map();
  for (const lead of leads || []) {
    if (!isHoldShown(lead)) continue;
    const hold = toHold(lead, today);
    const map = hold.bedId ? byBed : byRoom;
    const key = hold.bedId || hold.roomId;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(hold);
  }
  const cmp = (a, b) =>
    (a.date || "9999").localeCompare(b.date || "9999") || a.name.localeCompare(b.name);
  for (const list of [...byBed.values(), ...byRoom.values()]) list.sort(cmp);
  return { byBed, byRoom };
}

/** "Tentative · Nov 3" (+ " · overdue"). */
export function holdShortText(hold) {
  return `Tentative · ${hold.dateLabel}${hold.overdue ? " · overdue" : ""}`;
}

/** "Tentative · Nov 3 · Jane Doe" (+ " · overdue"). */
export function holdBadgeText(hold) {
  return `Tentative · ${hold.dateLabel} · ${hold.name}${hold.overdue ? " · overdue" : ""}`;
}

/** "2 leads holding" when more than one; null otherwise. */
export function multipleHoldText(holds) {
  return holds && holds.length > 1 ? `${holds.length} leads holding` : null;
}

/**
 * What a bed tile shows for its holds.
 *   kind 'tile'  — the bed is vacant: the whole tile takes the Tentative style.
 *   kind 'badge' — the bed is occupied/reserved/not available: keep its status
 *                  color and add a small Tentative badge.
 *   null         — no shown hold on this bed.
 * `bedStatus` is the getBedStatus() key; it is only read, never changed.
 */
export function bedHoldDisplay(bedStatus, holds) {
  if (!holds || holds.length === 0) return null;
  const first = holds[0];
  return {
    kind: bedStatus === "vacant" ? "tile" : "badge",
    holds,
    primaryText: bedStatus === "vacant" ? holdShortText(first) : holdBadgeText(first),
    name: first.name,
    multipleText: multipleHoldText(holds),
    overdue: holds.some((h) => h.overdue),
  };
}

/**
 * Other open leads holding the same bed (or, for a room-only hold, the same
 * room with no bed). Used for the lead-card warning. Never blocks a save.
 */
export function otherHolders(leads, lead) {
  if (!lead?.target_room_id) return [];
  return (leads || []).filter((l) =>
    l.id !== lead.id &&
    isHoldShown(l) &&
    (lead.target_bed_id
      ? l.target_bed_id === lead.target_bed_id
      : l.target_room_id === lead.target_room_id && !l.target_bed_id));
}

/**
 * Make the hold fields consistent before a save, so the database CHECKs never
 * refuse it: no home -> no room; no room -> no bed. Blank strings -> null.
 * Returns a NEW object with only the four hold-related keys normalized.
 */
export function applyTentativeHoldRules(data) {
  const out = { ...data };
  for (const k of ["target_facility_id", "target_room_id", "target_bed_id", "expected_move_in_date"]) {
    if (k in out && (out[k] === "" || out[k] === undefined)) out[k] = null;
  }
  if (!out.target_facility_id) out.target_room_id = null;
  if (!out.target_room_id) out.target_bed_id = null;
  return out;
}

/** Read-only lead-card text, e.g. "Rm 4 · Bed B · expected Nov 3" or null. */
export function holdSummary(lead, rooms, beds) {
  if (!lead?.target_room_id) return null;
  const room = (rooms || []).find((r) => r.id === lead.target_room_id);
  const bed = lead.target_bed_id ? (beds || []).find((b) => b.id === lead.target_bed_id) : null;
  const where = `Rm ${room?.room_number ?? "?"}${lead.target_bed_id ? ` · Bed ${bed?.bed_label ?? "?"}` : " (room only)"}`;
  const date = shortDate(lead.expected_move_in_date ? String(lead.expected_move_in_date) : null);
  return `${where} · expected ${date || "date not set"}`;
}
