// ============================================================================
// Acknowledged unavailability ↔ scheduling conflict helpers.
//
// A single source of truth for "has this caregiver told us they are unavailable
// on this service_date, and did the office acknowledge it?" — used by the
// scheduling board to warn-and-override before a shift is booked over an
// acknowledged unavailable day. This is deliberately a *warn*, not a hard block
// — real coverage emergencies happen — so the override reason is captured and
// stamped onto schedule_assignment.note.
//
// GUARD BEHAVIOUR IS UNCHANGED from the version shipped in PR #537. Only the
// wording moved: the gate is still "acknowledged only". A notice the office has
// not acknowledged yet, or one it flagged as a conflict, never blocks the board
// — the office has not agreed to staff around it.
//
// Statuses are the STORED codes; Acknowledged is stored 'approved' (see
// src/lib/unavailability.js for the mapping and the constraints behind it).
// ============================================================================
import { supabase } from '@/lib/supabaseClient';
import { STATUS } from '@/lib/unavailability';

// Prefix stamped on schedule_assignment.note when a scheduler books over an
// acknowledged unavailable day. Kept as an exact, greppable marker.
export const UNAVAILABLE_OVERRIDE_PREFIX = 'UNAVAILABLE OVERRIDE: ';

// Build the note string for an override. Always carries the typed reason.
export function unavailabilityOverrideNote(reason) {
  return UNAVAILABLE_OVERRIDE_PREFIX + String(reason || '').trim();
}

// Fetch every ACKNOWLEDGED unavailability row overlapping [startISO, endISO]. A
// row overlaps when it starts on/before the window end AND is either open-ended
// or ends on/after the window start. Dates are DATE columns; ISO 'YYYY-MM-DD'
// strings compare correctly as text.
export async function fetchAcknowledgedUnavailability(startISO, endISO) {
  if (!startISO || !endISO) return [];
  const { data, error } = await supabase
    .from('time_off')
    .select('id,staff_id,scope,reason,starts_on,ends_on,note,status')
    .eq('status', STATUS.ACKNOWLEDGED)
    .lte('starts_on', endISO)
    .or(`ends_on.is.null,ends_on.gte.${startISO}`);
  if (error) throw error;
  return data || [];
}

// Index acknowledged rows by staff_id → array of { starts_on, ends_on, reason }.
// Unlinked rows (no staff_id) can never match an assignment and are dropped.
export function buildUnavailabilityIndex(rows) {
  const idx = new Map();
  (rows || []).forEach((r) => {
    if (!r.staff_id) return;
    const list = idx.get(r.staff_id) || [];
    list.push({ starts_on: r.starts_on, ends_on: r.ends_on, reason: r.reason || null });
    idx.set(r.staff_id, list);
  });
  return idx;
}

// True when `serviceDate` (YYYY-MM-DD) falls inside an unavailable block. An
// open-ended block (ends_on null) covers everything from starts_on forward.
function dateInBlock(block, serviceDate) {
  if (!block.starts_on || serviceDate < block.starts_on) return false;
  if (block.ends_on && serviceDate > block.ends_on) return false;
  return true;
}

// The acknowledged block covering (staffId, serviceDate), or null. When a
// caregiver has several overlapping blocks the earliest-starting match wins
// (deterministic for the confirmation message).
export function findUnavailabilityConflict(index, staffId, serviceDate) {
  if (!index || !staffId || !serviceDate) return null;
  const list = index.get(staffId);
  if (!list || !list.length) return null;
  const hits = list.filter((b) => dateInBlock(b, serviceDate));
  if (!hits.length) return null;
  return hits.sort((a, b) => String(a.starts_on).localeCompare(String(b.starts_on)))[0];
}

// A Set of "staffId|serviceDate" keys for every acknowledged unavailable day in
// the loaded window, for cheap per-cell lookups in the grid.
export function buildUnavailableDayKeySet(rows, days) {
  const keys = new Set();
  const dayList = (days || []).map((d) => (typeof d === 'string' ? d : d.iso)).filter(Boolean);
  (rows || []).forEach((r) => {
    if (!r.staff_id) return;
    dayList.forEach((iso) => {
      if (dateInBlock({ starts_on: r.starts_on, ends_on: r.ends_on }, iso)) {
        keys.add(`${r.staff_id}|${iso}`);
      }
    });
  });
  return keys;
}

// Human-readable date range for a block, e.g. "Jul 5 – Jul 12" / "Jul 5 onward".
export function formatBlockRange(block) {
  const fmt = (iso) => {
    if (!iso) return '';
    const [y, m, d] = String(iso).split('-').map(Number);
    const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
    return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  };
  const start = fmt(block.starts_on);
  if (!block.ends_on) return `${start} onward`;
  const end = fmt(block.ends_on);
  return start === end ? start : `${start} – ${end}`;
}

// The blocking-confirmation sentence shown before scheduling over an
// acknowledged unavailable day.
export function unavailabilityConflictMessage(name, block) {
  const who = name || 'This caregiver';
  const range = formatBlockRange(block);
  const reason = block.reason ? ` (${block.reason})` : '';
  return `${who} told us they are unavailable ${range}${reason}, and we acknowledged it. Scheduling them anyway requires a reason.`;
}
