// ============================================================================
// Day confirmation — the counts a payout is read against, and the one rule
// that can stop a run.
//
// Every function here is pure and reads rows EXACTLY as
// get_period_payout_preview returns them. Nothing is recomputed: which days are
// approved, unconfirmed or unapproved is decided in Postgres, shared by every
// screen, and a second copy of that rule in JavaScript is how two screens start
// disagreeing about the same worker on payday.
//
// The three counts are disjoint and they mean different things:
//
//   approved_days      a signed, approved time report stands behind the day
//   unconfirmed_days   the day was SCHEDULED and there is no report at all —
//                      the board is acting as the pay record and nobody has
//                      confirmed the person was there
//   unapproved_days    a report EXISTS and is pending or rejected. This one
//                      pays ZERO today, with no warning, because it is in
//                      neither branch of the function's union
//
// The flag comes back on the rows as `require_approved` rather than being read
// from app_config here, so the screen and the amounts can never disagree about
// which rule produced them.
// ============================================================================

const num = (v) => Number(v) || 0;
const lines = (v) => (Array.isArray(v) ? v : []);

/**
 * Every unconfirmed / unapproved day in `rows`, flattened to one entry each,
 * naming the worker, the home and the date — which is what makes it findable.
 * A row's own lines already carry the home name, so nothing is looked up.
 */
function flatten(rows, key, kind) {
  const out = [];
  for (const r of rows || []) {
    for (const l of lines(r?.[key])) {
      out.push({
        kind,
        staffId: r.out_staff_id || r.staff_id || null,
        worker: r.worker || '',
        llc: r.paying_llc || null,
        home: l?.home || '',
        date: l?.date || '',
        status: l?.status || null,
        // Report-only fields the SQL adds to unapproved lines (2026-11-04).
        // Absent on unconfirmed lines and on rows from before that migration.
        timecardId: l?.timecard_id || null,
        group: unapprovedGroup(l),
        reason: l?.reason || null,
        rejectionNote: l?.rejection_note || null,
      });
    }
  }
  return out.sort(
    (a, b) => String(a.date).localeCompare(String(b.date))
      || a.worker.localeCompare(b.worker)
      || a.home.localeCompare(b.home),
  );
}

/**
 * Which of the three yellow-box groups an unapproved line belongs to. The SQL
 * decides it (`group`, from the same board check the timesheets screen uses);
 * this only falls back for a line from before that field existed, so a
 * rejected card is never described as waiting on approval.
 */
export const UNAPPROVED_GROUPS = [
  { key: 'not_on_board', title: 'Not on the board, not payable' },
  { key: 'rejected', title: 'Rejected, needs the worker or you' },
  { key: 'waiting', title: 'Waiting on approval' },
];

export function unapprovedGroup(line) {
  const g = line?.group;
  if (g === 'not_on_board' || g === 'rejected' || g === 'waiting') return g;
  if (line?.status === 'rejected') return 'rejected';
  return 'waiting';
}

/** Unapproved items split into the three groups, in UNAPPROVED_GROUPS order. */
export function groupUnapproved(items = []) {
  const by = { not_on_board: [], rejected: [], waiting: [] };
  for (const it of items) by[it.group || unapprovedGroup(it)].push(it);
  return UNAPPROVED_GROUPS.map((g) => ({ ...g, items: by[g.key] }));
}

/**
 * The header numbers, over whatever set of rows the screen is showing.
 *
 * SUPPLEMENTAL rows are money from an earlier period with no days behind them.
 * They carry zero in all three counts, so they fall out of these totals on
 * their own — they are not filtered, because filtering them would be a second
 * rule to keep in step with the SQL.
 */
export function dayConfirmationTotals(rows = []) {
  const totals = rows.reduce(
    (acc, r) => {
      acc.totalDays += num(r.days);
      acc.approvedDays += num(r.approved_days);
      acc.unconfirmedDays += num(r.unconfirmed_days);
      acc.unapprovedDays += num(r.unapproved_days);
      return acc;
    },
    { totalDays: 0, approvedDays: 0, unconfirmedDays: 0, unapprovedDays: 0 },
  );
  return {
    ...totals,
    // Every row carries the same flag value; the first row that states one
    // wins. No rows means nothing to block, so the safe reading is "off".
    requireApproved: !!rows.find((r) => r?.require_approved !== undefined
      && r?.require_approved !== null)?.require_approved,
    unconfirmed: flatten(rows, 'unconfirmed_lines', 'unconfirmed'),
    unapproved: flatten(rows, 'unapproved_lines', 'unapproved'),
  };
}

/**
 * How a row should read. Unconfirmed is the louder of the two: a day the board
 * invented has nobody behind it, while a pending report has a person who filed
 * it and a supervisor who has not clicked yet.
 */
export function rowConfirmationTone(row) {
  if (num(row?.unconfirmed_days) > 0) return 'unconfirmed';
  if (num(row?.unapproved_days) > 0) return 'unapproved';
  return 'clear';
}

/**
 * Why the payout run cannot start, or null when it can.
 *
 * ONLY the flag blocks. With it off these counts are reported and the run
 * proceeds exactly as it always has — that is the entire point of shipping this
 * dark, and a screen that blocked anyway would be the payroll outage the flag
 * exists to avoid.
 *
 * Unapproved days are NOT a block. They pay zero either way, the fix is a
 * supervisor approving a report that already exists, and holding a whole
 * company's payroll for it would punish the wrong people. They are reported in
 * amber alongside, every time.
 */
export function payoutBlockReason(totals) {
  if (!totals?.requireApproved) return null;
  const n = num(totals.unconfirmedDays);
  if (n <= 0) return null;
  return `${n} scheduled day${n === 1 ? '' : 's'} ${n === 1 ? 'has' : 'have'} no signed time report. `
    + 'Approved time reports are required for payout, so those days would pay nothing. '
    + 'Confirm or remove them on the schedule board, or have the reports approved, then run the payout.';
}

/**
 * A REPORT-ONLY row: a worker whose whole period is unapproved reports, so the
 * function has no day row to hang them on and emits a row with zero in every
 * money column purely so they are not invisible.
 *
 * Derived rather than flagged, because the shape IS the definition: not
 * supplemental, no days, no home, and something outstanding. There is nothing
 * to pay on one of these, so the screen must not offer to pay it.
 */
export function isReportOnlyRow(row) {
  if (!row || row.supplemental) return false;
  if (num(row.days) !== 0) return false;
  if (row.worked_at) return false;
  return num(row.unconfirmed_days) > 0 || num(row.unapproved_days) > 0;
}

/** True when the counts are worth showing at all. */
export function hasDayConfirmationIssues(totals) {
  return num(totals?.unconfirmedDays) > 0 || num(totals?.unapprovedDays) > 0;
}
