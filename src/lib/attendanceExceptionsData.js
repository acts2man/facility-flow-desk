// ============================================================================
// Attendance Exceptions — read-only data + classification.
//
// The report reads schedule_assignment (the caregiver ack fields, populated by
// each caregiver's emailed pre-shift link OR by the office from the Scheduling
// cell menu) and timecard (READ-ONLY — this screen never writes a timesheet),
// then classifies each assigned shift into exactly one exception category.
//
// Columns used (all already live on schedule_assignment):
//   ack_status        'confirmed' | 'late' | 'absent' | NULL (no response)
//   ack_at            timestamptz  — when the ack was recorded
//   expected_arrival  time         — set when ack_status='late'
//   absence_reason    text         — set when ack_status='absent'
//   exception_type    text         — 'no_call_no_show' when the OFFICE flags a
//                                     no-show proactively (CHECK on ack_status
//                                     has no no-show value; see schedulingData)
//   shift_start/end   timestamptz  — real shift instants (Pacific-faithful)
//
// A timecard keyed (staff_id, facility_id, work_date) means the caregiver
// actually worked — its PRESENCE resolves a would-be no-call-no-show.
// ============================================================================
import { supabase } from '@/lib/supabaseClient';
import { getPeriodAssignments } from '@/lib/schedulingData';

export const TZ = 'America/Los_Angeles';

// One row per category — label, short code, and a severity weight used to sort
// caregivers worst-first. No-call-no-show is the one that matters most.
export const CATEGORIES = {
  NCNS: { key: 'NCNS', label: 'No-Call No-Show', short: 'NCNS', weight: 1000 },
  ABSENT: { key: 'ABSENT', label: 'Absent', short: 'Absent', weight: 100 },
  LATE: { key: 'LATE', label: 'Late', short: 'Late', weight: 10 },
  NO_RESPONSE: { key: 'NO_RESPONSE', label: 'No Response', short: 'No Response', weight: 1 },
};
export const CATEGORY_ORDER = ['NCNS', 'ABSENT', 'LATE', 'NO_RESPONSE'];

// ── Time helpers (all Pacific) ──────────────────────────────────────────────
const _clockFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ, hour12: false, hour: '2-digit', minute: '2-digit',
});
// Minutes-of-day (LA wall clock) for a timestamptz ISO string.
function laClockMinutes(iso) {
  if (!iso) return null;
  const parts = _clockFmt.formatToParts(new Date(iso));
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const m = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  return h * 60 + m;
}
// Minutes-of-day for a Postgres `time` string ('HH:MM' or 'HH:MM:SS').
function timeStrMinutes(t) {
  if (!t) return null;
  const [h, m] = String(t).split(':').map(Number);
  if (Number.isNaN(h)) return null;
  return h * 60 + (m || 0);
}

// Display: 'HH:MM' (24h→12h) for a Postgres time string, LA wall clock.
export function formatTimeStr(t) {
  const mins = timeStrMinutes(t);
  if (mins == null) return '—';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  const ampm = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${ampm}`;
}
// Display: shift start-of-day clock for a timestamptz, LA.
export function formatInstantClock(iso) {
  if (!iso) return '—';
  return _clockFmt
    .format(new Date(iso))
    .replace(/^(\d{2}):(\d{2})$/, (_, h, m) => {
      const hh = Number(h);
      const ampm = hh >= 12 ? 'PM' : 'AM';
      const h12 = hh % 12 === 0 ? 12 : hh % 12;
      return `${h12}:${m} ${ampm}`;
    });
}

// ── Classification ──────────────────────────────────────────────────────────
// Returns a CATEGORIES key or null (not an exception). Mutually exclusive so the
// per-caregiver rollup counts never double-count a shift.
export function classifyRow(row, { now, hasTimecard }) {
  const ack = row.ack_status || null;
  const started = row.shift_start ? new Date(row.shift_start) <= now : false;
  const ended = row.shift_end ? new Date(row.shift_end) <= now : false;
  const flaggedNoShow = row.exception_type === 'no_call_no_show';

  // A real caregiver response wins first.
  if (ack === 'late') return 'LATE';
  if (ack === 'absent') return 'ABSENT';

  // No-call-no-show: only for an assigned caregiver with NO timecard. Fires when
  // the office flagged it proactively, or (derived) once the shift has ended with
  // no response / a bare confirm and still nobody clocked in.
  if (row.staff_id && !hasTimecard) {
    if (flaggedNoShow) return 'NCNS';
    if (ended && (ack === null || ack === 'confirmed')) return 'NCNS';
  }

  // No response: still silent, shift is underway but not yet ended.
  if (ack === null && started && !ended) return 'NO_RESPONSE';

  return null;
}

// Minutes late = expected arrival − scheduled shift start (both LA wall clock).
// null when not a LATE row or the arrival time is missing.
export function minutesLate(row) {
  if (row.ack_status !== 'late') return null;
  const exp = timeStrMinutes(row.expected_arrival);
  const start = laClockMinutes(row.shift_start);
  if (exp == null || start == null) return null;
  return exp - start;
}

// ── Timecards in range (read-only) ──────────────────────────────────────────
// Returns a Set of `${staff_id}|${facility_id}|${work_date}` keys. Paged so a
// wide range is never silently truncated at PostgREST's 1000-row cap.
export async function getWorkedKeySet(startISO, endISO) {
  const PAGE = 1000;
  const set = new Set();
  let from = 0;
  for (;;) {
    const { data, error } = await supabase
      .from('timecard')
      .select('staff_id,facility_id,work_date')
      .gte('work_date', startISO)
      .lte('work_date', endISO)
      .range(from, from + PAGE - 1);
    if (error) throw error;
    if (!data || data.length === 0) break;
    for (const t of data) {
      if (t.staff_id && t.facility_id && t.work_date) {
        set.add(`${t.staff_id}|${t.facility_id}|${t.work_date}`);
      }
    }
    if (data.length < PAGE) break;
    from += PAGE;
  }
  return set;
}

// ── Main fetch ──────────────────────────────────────────────────────────────
// Returns { exceptions, generatedAt } where each exception is the raw
// schedule_assignment row plus { category, minutes_late, has_timecard }.
// Enrichment with staff / facility / LLC display names is left to the page,
// which already has the scheduling bootstrap maps.
export async function getAttendanceExceptions(startISO, endISO, nowDate) {
  const now = nowDate || new Date();
  const [rows, worked] = await Promise.all([
    getPeriodAssignments(startISO, endISO),
    getWorkedKeySet(startISO, endISO),
  ]);
  const exceptions = [];
  for (const row of rows) {
    const hasTimecard = !!(
      row.staff_id &&
      row.facility_id &&
      worked.has(`${row.staff_id}|${row.facility_id}|${row.service_date}`)
    );
    const category = classifyRow(row, { now, hasTimecard });
    if (!category) continue;
    exceptions.push({
      ...row,
      category,
      has_timecard: hasTimecard,
      minutes_late: minutesLate(row),
    });
  }
  return { exceptions, generatedAt: now };
}
