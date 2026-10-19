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
// Each shown hold renders as its OWN card in the room's bed grid on the Vacancy
// Tracker. Bed tiles keep their real colors; the Tentative card is never
// counted as occupied and never touches openings or Mismatch.
//
// Database twins: supabase/migrations/20261012133304_lead_tentative_hold.sql
// (CHECKs + lead_tentative_hold_validate + lead_tentative_hold_audit) and
// 20261013202556_lead_tentative_status.sql (tentative_status CHECKs + labels).

/**
 * Tentative hold status: the ONLY list of stored values and labels on the
 * client. Mirrors lead_tentative_status_check and
 * public.lead_tentative_status_label() in
 * supabase/migrations/20261013202556_lead_tentative_status.sql;
 * src/lib/__tests__/tentativeHold.test.js fails if they drift.
 */
export const TENTATIVE_STATUS_OTHER = "other";
export const TENTATIVE_STATUSES = [
  { value: "pending_mastercare_approval", label: "Pending MasterCare Approval" },
  { value: "pending_discharge", label: "Pending hospital/SNF discharge" },
  { value: "waiting_move_out", label: "Waiting on current resident to move out" },
  { value: "waiting_paperwork", label: "Waiting on paperwork/signing" },
  { value: "move_in_confirmed", label: "Move-in confirmed" },
  { value: "pending_loa", label: "Pending LOA from payer" },
  { value: "pending_transition_plan", label: "Pending approved transition plan" },
  { value: TENTATIVE_STATUS_OTHER, label: "Other" },
];

/** Display label for a lead's hold status, or null when none. */
export function tentativeStatusLabel(lead) {
  const v = lead?.tentative_status;
  if (!v) return null;
  if (v === TENTATIVE_STATUS_OTHER) {
    const t = String(lead?.tentative_status_other || "").trim();
    return t ? `Other: ${t}` : "Other";
  }
  return TENTATIVE_STATUSES.find((s) => s.value === v)?.label || v;
}

/** Lead statuses whose holds are hidden from the Vacancy Tracker. */
export const HOLD_HIDDEN_STATUSES = new Set(["placed", "closed_lost"]);

/**
 * Tentative card: light sky blue + dashed border. Deliberately unlike the cyan
 * "Reserved" (#00ffff in src/lib/bedStatusColor.js), which is a real reserved
 * Assignment. Used only on the Tentative card, never on a bed tile.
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

/** Display record for one hold (one Tentative card). */
export function toHold(lead, today) {
  const date = lead.expected_move_in_date ? String(lead.expected_move_in_date).slice(0, 10) : null;
  return {
    leadId: lead.id,
    name: leadName(lead),
    initials: initialsOf(lead),
    roomId: lead.target_room_id,
    bedId: lead.target_bed_id || null,
    date,
    dateLabel: shortDate(date),
    moveInText: date ? `Move-in: ${shortDate(date)}` : "Move-in date: not set",
    statusLabel: tentativeStatusLabel(lead),
    overdue: isHoldOverdue(lead, today),
  };
}

function initialsOf(lead) {
  const a = String(lead?.first_name || "").trim()[0] || "";
  const b = String(lead?.last_name || "").trim()[0] || "";
  return (a + b).toUpperCase() || "?";
}

/**
 * Index the shown holds for the Vacancy Tracker: roomId -> cards[] (bed holds
 * and room-only holds alike; each becomes its own Tentative card in that
 * room). Sorted by expected date (unset last), then name. `sameBedCount` on
 * each card is how many shown holds name the same bed (1 = only this one).
 */
export function indexTentativeHolds(leads, today) {
  const byRoom = new Map();
  const bedCounts = new Map();
  for (const lead of leads || []) {
    if (!isHoldShown(lead)) continue;
    const hold = toHold(lead, today);
    if (!byRoom.has(hold.roomId)) byRoom.set(hold.roomId, []);
    byRoom.get(hold.roomId).push(hold);
    if (hold.bedId) bedCounts.set(hold.bedId, (bedCounts.get(hold.bedId) || 0) + 1);
  }
  const cmp = (a, b) =>
    (a.date || "9999").localeCompare(b.date || "9999") || a.name.localeCompare(b.name);
  for (const list of byRoom.values()) {
    list.sort(cmp);
    for (const h of list) h.sameBedCount = h.bedId ? bedCounts.get(h.bedId) : 1;
  }
  return { byRoom };
}

/**
 * Header counter: how many Tentative cards are on the board (rooms in
 * `roomIds`, i.e. the rooms the tracker renders), and how many have a date.
 * Never feeds Occupied / Vacant.
 */
export function countTentativeCards(index, roomIds) {
  let total = 0;
  let withDate = 0;
  for (const roomId of roomIds || []) {
    for (const h of index?.byRoom.get(roomId) || []) {
      total += 1;
      if (h.date) withDate += 1;
    }
  }
  return { total, withDate };
}

/** Top-left pill text on a Tentative card: the room only, e.g. "Rm 4". */
export function cardPlaceText(hold, roomNumber) {
  // Room only, never the bed: the chosen bed may be occupied by a real
  // resident, and "Rm 1 · Bed A" on a second card reads as a double-booking.
  return `Rm ${roomNumber}`;
}

/** Hover tooltip for the card's place label: "Prefers Bed A", or null (room-only hold). */
export function cardPlaceTitle(hold, beds) {
  if (!hold?.bedId) return null;
  const bed = (beds || []).find((b) => b.id === hold.bedId);
  return `Prefers Bed ${bed?.bed_label ?? "?"}`;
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

/** Every lead column the hold owns (plus the home it hangs off). */
export const HOLD_FIELDS = [
  "target_facility_id", "target_room_id", "target_bed_id", "expected_move_in_date",
  "tentative_status", "tentative_status_other",
];

/** Form-level problem that would make the database refuse the save, or null. */
export function tentativeHoldError(form) {
  if (form?.target_room_id && form.tentative_status === TENTATIVE_STATUS_OTHER
      && !String(form.tentative_status_other || "").trim()) {
    return "Type the status for Other, or pick another status.";
  }
  return null;
}

/**
 * Make the hold fields consistent before a save, so the database CHECKs never
 * refuse it: no home -> no room; no room -> no bed and no status; status
 * other than 'other' -> no free text. Blank strings -> null. Returns a NEW
 * object; only the hold keys are normalized.
 */
export function applyTentativeHoldRules(data) {
  const out = { ...data };
  for (const k of HOLD_FIELDS) {
    if (k in out && (out[k] === "" || out[k] === undefined)) out[k] = null;
  }
  if (!out.target_facility_id) out.target_room_id = null;
  if (!out.target_room_id) {
    out.target_bed_id = null;
    if ("tentative_status" in out) out.tentative_status = null;
  }
  // Free text only with 'other' (lead_tentative_status_other_check).
  if ("tentative_status_other" in out || "tentative_status" in out) {
    if (out.tentative_status !== TENTATIVE_STATUS_OTHER) out.tentative_status_other = null;
    else if (typeof out.tentative_status_other === "string") out.tentative_status_other = out.tentative_status_other.trim() || null;
  }
  return out;
}

/**
 * Read-only lead-card text for a set hold, e.g.
 * "Tentative: #10 Golden Residence · Rm 4 · Bed B" (room-only: "· whole room").
 * `facilityLabelFn` formats the home (UI label with #NN). Null when no hold.
 */
export function holdPlaceText(lead, { facilities, rooms, beds, facilityLabelFn = (f) => f?.name || "" } = {}) {
  if (!lead?.target_room_id) return null;
  const fac = (facilities || []).find((f) => f.id === lead.target_facility_id);
  const room = (rooms || []).find((r) => r.id === lead.target_room_id);
  const bed = lead.target_bed_id ? (beds || []).find((b) => b.id === lead.target_bed_id) : null;
  const home = facilityLabelFn(fac) || "Unknown home";
  const where = lead.target_bed_id ? `Bed ${bed?.bed_label ?? "?"}` : "whole room";
  return `Tentative: ${home} · Rm ${room?.room_number ?? "?"} · ${where}`;
}

/** "Nov 3" or "date not set" for the lead card. */
export function holdDateText(lead) {
  return shortDate(lead?.expected_move_in_date ? String(lead.expected_move_in_date) : null) || "date not set";
}
