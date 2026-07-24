// ============================================================================
// Approved time-off ↔ scheduling conflict helpers.
//
// A single source of truth for "is this staff member on APPROVED time off on
// this service_date?" used by the scheduling board to warn-and-override before
// a shift is booked over someone's approved PTO. This is deliberately a *warn*,
// not a hard block — real coverage emergencies happen — so the override reason
// is captured and stamped onto schedule_assignment.note.
//
// Only status='approved' rows gate scheduling. Pending/denied requests never
// block the board (a request nobody approved is not protected time off).
// ============================================================================
import { supabase } from '@/lib/supabaseClient';

// Prefix stamped on schedule_assignment.note when a scheduler books over
// approved time off. Kept as an exact, greppable marker.
export const PTO_OVERRIDE_PREFIX = 'PTO OVERRIDE: ';

// Build the note string for an override. Always carries the typed reason.
export function ptoOverrideNote(reason) {
  return PTO_OVERRIDE_PREFIX + String(reason || '').trim();
}

// Fetch every APPROVED time-off row overlapping [startISO, endISO]. A row
// overlaps when it starts on/before the window end AND is either open-ended or
// ends on/after the window start. Dates are DATE columns; ISO 'YYYY-MM-DD'
// strings compare correctly as text.
export async function fetchApprovedTimeOff(startISO, endISO) {
  if (!startISO || !endISO) return [];
  const { data, error } = await supabase
    .from('time_off')
    .select('id,staff_id,scope,reason,starts_on,ends_on,note,status')
    .eq('status', 'approved')
    .lte('starts_on', endISO)
    .or(`ends_on.is.null,ends_on.gte.${startISO}`);
  if (error) throw error;
  return data || [];
}

// Index approved rows by staff_id → array of { starts_on, ends_on, reason }.
// Unlinked rows (no staff_id) can never match an assignment and are dropped.
export function buildPtoIndex(rows) {
  const idx = new Map();
  (rows || []).forEach((r) => {
    if (!r.staff_id) return;
    const list = idx.get(r.staff_id) || [];
    list.push({ starts_on: r.starts_on, ends_on: r.ends_on, reason: r.reason || null });
    idx.set(r.staff_id, list);
  });
  return idx;
}

// True when `serviceDate` (YYYY-MM-DD) falls inside a time-off block. An
// open-ended block (ends_on null) covers everything from starts_on forward.
function dateInBlock(block, serviceDate) {
  if (!block.starts_on || serviceDate < block.starts_on) return false;
  if (block.ends_on && serviceDate > block.ends_on) return false;
  return true;
}

// The approved time-off block covering (staffId, serviceDate), or null. When a
// staff member has several overlapping blocks the earliest-starting match wins
// (deterministic for the confirmation message).
export function findPtoConflict(ptoIndex, staffId, serviceDate) {
  if (!ptoIndex || !staffId || !serviceDate) return null;
  const list = ptoIndex.get(staffId);
  if (!list || !list.length) return null;
  const hits = list.filter((b) => dateInBlock(b, serviceDate));
  if (!hits.length) return null;
  return hits.sort((a, b) => String(a.starts_on).localeCompare(String(b.starts_on)))[0];
}

// A Set of "staffId|serviceDate" keys for every approved-PTO day in the loaded
// window, for cheap per-cell lookups in the grid.
export function buildPtoDayKeySet(rows, days) {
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

// The blocking-confirmation sentence shown before scheduling over approved PTO.
export function ptoConflictMessage(name, block) {
  const who = name || 'This caregiver';
  const range = formatBlockRange(block);
  const reason = block.reason ? ` (${block.reason})` : '';
  return `${who} has approved time off ${range}${reason}. Scheduling them anyway requires a reason.`;
}
