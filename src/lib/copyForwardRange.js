// ============================================================================
// Copy forward — source/target window derivation and the skipped-conflict
// report. Pure functions: no Supabase, no React, no date-fns, so both the
// dialog and the unit tests read the SAME arithmetic.
//
// WHY THIS EXISTS
// ---------------
// The button used to say "Copy last week" while the copy took the whole
// previous PAY PERIOD (14 days) — the dialog's own arrow line said so, and
// contradicted the button that opened it. A Team Lead who wanted to repeat one
// week had no way to ask for one. The range is now an explicit choice made
// inside the dialog, and every window on screen is derived here from that
// choice, so the label can never drift from what is copied again.
//
// THE TWO RANGES (both anchored on the pay period currently on the board)
//   'period' — the DEFAULT, and today's behaviour exactly: the whole previous
//              pay period → the whole period on the board.
//   'week'   — the most recent 7 days of that source period → the first 7 days
//              of the period on the board.
//
// The target NEVER leaves the period on the board: a 7-day copy lands inside
// it, so a copy can no more reach a different (or locked) pay period than it
// could before.
// ============================================================================

export const COPY_RANGE = { WEEK: 'week', PERIOD: 'period' };

// The 14-day option stays the default so existing muscle memory is unchanged.
export const DEFAULT_COPY_RANGE = COPY_RANGE.PERIOD;

// One week, in days. The 'week' option copies this many days unless the period
// itself is shorter (then the period length is the ceiling).
export const WEEK_DAYS = 7;

// Shift a YYYY-MM-DD by N days in UTC calendar arithmetic (no DST slip).
export function shiftISO(iso, days) {
  const [Y, M, D] = String(iso).split('-').map(Number);
  const dt = new Date(Date.UTC(Y, M - 1, D + days));
  const mm = `${dt.getUTCMonth() + 1}`.padStart(2, '0');
  const dd = `${dt.getUTCDate()}`.padStart(2, '0');
  return `${dt.getUTCFullYear()}-${mm}-${dd}`;
}

// Inclusive day-span of [startISO, endISO] (an 8/8–8/21 period → 14).
export function inclusiveDays(startISO, endISO) {
  const [Y1, M1, D1] = String(startISO).split('-').map(Number);
  const [Y2, M2, D2] = String(endISO).split('-').map(Number);
  return Math.round((Date.UTC(Y2, M2 - 1, D2) - Date.UTC(Y1, M1 - 1, D1)) / 86400000) + 1;
}

/**
 * Source/target windows for a copy-forward of `range` into `period`.
 *
 * `span` days are copied. The source window is the `span` days immediately
 * BEFORE the period starts and the target window is the first `span` days OF
 * the period, so the day offset is always exactly `span` and each source shift
 * lands `span` days later — the same rule for 7 as for 14.
 *
 *   period 8/22–9/4, range 'period' → source 8/8–8/21  → target 8/22–9/4
 *   period 8/22–9/4, range 'week'   → source 8/15–8/21 → target 8/22–8/28
 *
 * Returns null when the period is not loaded yet.
 */
export function copyForwardWindows(period, range = DEFAULT_COPY_RANGE) {
  if (!period?.period_start || !period?.period_end) return null;
  const periodLen = inclusiveDays(period.period_start, period.period_end);
  if (!(periodLen > 0)) return null;
  // A period shorter than a week clamps the 'week' option to the period, so the
  // target can never spill past period_end into the next (possibly locked) one.
  const span = range === COPY_RANGE.WEEK ? Math.min(WEEK_DAYS, periodLen) : periodLen;
  return {
    range,
    span,
    sourceStart: shiftISO(period.period_start, -span),
    sourceEnd: shiftISO(period.period_start, -1),
    targetStart: period.period_start,
    targetEnd: shiftISO(period.period_start, span - 1),
  };
}

// "Aug 22" — UTC-pinned so a YYYY-MM-DD never renders as the day before.
export function formatDayISO(iso) {
  if (!iso) return '';
  const [Y, M, D] = String(iso).split('-').map(Number);
  const dt = new Date(Date.UTC(Y, (M || 1) - 1, D || 1));
  return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

// A run of dates for one caregiver, month named once: "Aug 22, 23, 24", and
// "Aug 31, Sep 1" when the run crosses a month.
export function formatDayList(isoList) {
  const sorted = [...new Set((isoList || []).filter(Boolean))].sort();
  let lastMonth = null;
  return sorted
    .map((iso) => {
      const [, M, D] = String(iso).split('-').map(Number);
      const day = String(D);
      if (M === lastMonth) return day;
      lastMonth = M;
      return formatDayISO(iso);
    })
    .join(', ');
}

/**
 * Group the conflict records copyWeekScoped returns into one line per
 * caregiver, e.g. "Siteri Senitirau — Aug 22, 23, 24 — acknowledged unavailable".
 *
 * `nameFor(conflict)` resolves the display name (the caller has the staff
 * directory; this module deliberately does not). Grouping is by staff_id when
 * the row is linked, else by the raw spreadsheet name.
 */
export function groupConflictsByStaff(conflicts, nameFor) {
  const byKey = new Map();
  (conflicts || []).forEach((c) => {
    const key = c.staff_id ? `s:${c.staff_id}` : `n:${c.source_name || ''}`;
    const entry = byKey.get(key) || {
      key,
      staff_id: c.staff_id || null,
      name: (nameFor ? nameFor(c) : null) || c.source_name || 'Caregiver',
      dates: [],
      reasons: new Set(),
    };
    entry.dates.push(c.service_date);
    if (c.reason) entry.reasons.add(c.reason);
    byKey.set(key, entry);
  });
  return [...byKey.values()]
    .map((e) => ({
      key: e.key,
      staff_id: e.staff_id,
      name: e.name,
      dates: [...new Set(e.dates)].sort(),
      reasons: [...e.reasons],
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// One human sentence per caregiver. "acknowledged unavailable" is the constant
// half — the caregiver's own reason (not_available / personal / …) is appended
// only when the notice carries one.
export function describeSkippedConflicts(conflicts, nameFor, reasonLabel) {
  return groupConflictsByStaff(conflicts, nameFor).map((g) => {
    const label = g.reasons
      .map((r) => (reasonLabel ? reasonLabel(r) : r))
      .filter(Boolean)
      .join(', ');
    return `${g.name} — ${formatDayList(g.dates)} — acknowledged unavailable${label ? ` (${label})` : ''}`;
  });
}
