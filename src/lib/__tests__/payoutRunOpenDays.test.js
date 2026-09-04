import { describe, it, expect } from 'vitest';
import {
  runDayShortfall, openDaysByEntry, isBulkSelectable,
} from '@/lib/payoutRun';

// ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
// Building a draft counts APPROVED days only. The preview it was drafted from
// counts scheduled days too, so a worker routinely lands on the run with fewer
// days than the screen behind it showed — Marie Ann Taylor 14 → 12, Merewalesi
// Qalikalsi 4 → 1.
//
// Dropping those days is correct. Doing it silently is not: an operator seeing
// 1 day for somebody who worked 4 cannot tell whether the schedule, the rate or
// the approval queue is what is wrong.
//
// These are the two pure functions the screen reads. Both take open_days /
// open_dates STRAIGHT off get_period_payout_preview — neither recomputes what
// is open, because that rule lives in Postgres and is shared with
// get_outstanding_payouts.

// The two real cases, in the shape get_payout_run_entries returns.
const entry = (over = {}) => ({
  entry_id: 'e1', staff_id: 's1', staff_name: 'Marie Ann Taylor',
  pay_basis: 'daily', days_worked: 12, rate: 165,
  gross_disbursement: 1980, adjustments_total: 0, net_disbursement: 1980,
  llc_id: 'LLC-0004', payment_status: 'pending', ...over,
});
const preview = (over = {}) => ({
  out_staff_id: 's1', worker: 'Marie Ann Taylor', paying_llc: 'LLC-0004',
  days: 14, open_days: 2, open_dates: ['2026-08-30', '2026-08-31'], ...over,
});

describe('runDayShortfall — what the build left out', () => {
  it('reports the difference on the worker who lost days', () => {
    const { byEntry, totalMissing, absentWorkers } = runDayShortfall([entry()], [preview()]);
    expect(totalMissing).toBe(2);
    expect(absentWorkers).toEqual([]);
    expect(byEntry.e1).toMatchObject({
      missing: 2, previewDays: 14, runDays: 12, worker: 'Marie Ann Taylor',
    });
  });

  it('names the dates rather than only counting them', () => {
    // "3 days unsettled" tells an operator nothing they can act on.
    const { byEntry } = runDayShortfall([entry()], [preview()]);
    expect(byEntry.e1.dates).toEqual(['2026-08-30', '2026-08-31']);
  });

  it('says nothing when the run pays every day the preview counted', () => {
    const { byEntry, totalMissing } = runDayShortfall(
      [entry({ days_worked: 14 })],
      [preview({ open_days: 0, open_dates: [] })],
    );
    expect(totalMissing).toBe(0);
    expect(byEntry).toEqual({});
  });

  it('never reports a NEGATIVE shortfall as a chip', () => {
    // A run paying more days than the preview counted is a different bug and
    // an amber "−2 days not counted" chip would be nonsense.
    const { byEntry, totalMissing } = runDayShortfall(
      [entry({ days_worked: 16 })], [preview()],
    );
    expect(totalMissing).toBe(0);
    expect(byEntry).toEqual({});
  });

  it('collapses a worker who covered two homes for the same company', () => {
    // The preview is one row per (worker, paying LLC); a run can carry two
    // homes. Comparing per row would invent a shortfall on each of them.
    const rows = [
      entry({ entry_id: 'a', days_worked: 8, facility_name: 'Vita Bella III' }),
      entry({ entry_id: 'b', days_worked: 4, facility_name: 'Legacy Lane' }),
    ];
    const { byEntry, totalMissing } = runDayShortfall(rows, [preview()]);
    expect(totalMissing).toBe(2);
    // One chip, on the row carrying the most days.
    expect(Object.keys(byEntry)).toEqual(['a']);
  });

  it('reports Merewalesi Qalikalsi, 4 days down to 1', () => {
    const { byEntry, totalMissing } = runDayShortfall(
      [entry({ entry_id: 'm', staff_id: 's2', staff_name: 'Merewalesi Qalikalsi', days_worked: 1 })],
      [preview({
        out_staff_id: 's2', worker: 'Merewalesi Qalikalsi', days: 4,
        open_days: 3, open_dates: ['2026-08-25', '2026-08-26', '2026-08-27'],
      })],
    );
    expect(totalMissing).toBe(3);
    expect(byEntry.m.missing).toBe(3);
    expect(byEntry.m.dates).toHaveLength(3);
  });

  it('reports a worker with NO line on the run at all, separately', () => {
    // Not one of their days was approved, so there is no row to hang a chip on.
    // Saying nothing about them is the same defect, worse.
    const { byEntry, absentWorkers, totalMissing } = runDayShortfall(
      [],
      [preview({ out_staff_id: 's3', worker: 'Torika Cowa', days: 5, open_days: 5 })],
    );
    expect(byEntry).toEqual({});
    expect(totalMissing).toBe(5);
    expect(absentWorkers).toEqual([
      { staffId: 's3', worker: 'Torika Cowa', missing: 5, dates: ['2026-08-30', '2026-08-31'] },
    ]);
  });

  it('leaves a monthly-rate worker alone', () => {
    // A monthly line has days_worked NULL — it is not paid by the day, so the
    // preview's day count is not a promise about it.
    const { byEntry, totalMissing, absentWorkers } = runDayShortfall(
      [entry({ pay_basis: 'monthly', days_worked: null })],
      [preview()],
    );
    expect(byEntry).toEqual({});
    expect(absentWorkers).toEqual([]);
    expect(totalMissing).toBe(0);
  });

  it('sums across workers for the run header', () => {
    const { totalMissing } = runDayShortfall(
      [
        entry({ entry_id: 'a', staff_id: 's1', days_worked: 12 }),
        entry({ entry_id: 'b', staff_id: 's2', days_worked: 1 }),
      ],
      [
        preview({ out_staff_id: 's1', days: 14 }),
        preview({ out_staff_id: 's2', days: 4 }),
      ],
    );
    expect(totalMissing).toBe(5);
  });

  it('survives empty and missing input rather than throwing on a loading screen', () => {
    expect(runDayShortfall()).toEqual({ byEntry: {}, absentWorkers: [], totalMissing: 0 });
    expect(runDayShortfall([], [])).toEqual({ byEntry: {}, absentWorkers: [], totalMissing: 0 });
  });
});

describe('openDaysByEntry — who is not payable yet', () => {
  it('flags every row of a worker with open days, not just one', () => {
    // The rule is about the person. A bulk tick on their second home would pay
    // them just as wrongly as one on their first.
    const rows = [entry({ entry_id: 'a' }), entry({ entry_id: 'b' })];
    const open = openDaysByEntry(rows, [preview()]);
    expect(Object.keys(open).sort()).toEqual(['a', 'b']);
    expect(open.a).toEqual({ n: 2, dates: ['2026-08-30', '2026-08-31'] });
  });

  it('flags nobody when every scheduled day is settled', () => {
    expect(openDaysByEntry([entry()], [preview({ open_days: 0, open_dates: null })])).toEqual({});
  });

  it('reads open_days off the preview rather than deriving it', () => {
    // The number comes back as-is, even when it does not equal the shortfall:
    // a pending timecard is an open day that the run still paid for, and the
    // two are genuinely different questions.
    const open = openDaysByEntry([entry({ days_worked: 14 })], [preview({ days: 14, open_days: 3 })]);
    expect(open.e1.n).toBe(3);
  });
});

describe('isBulkSelectable — the house rule, applied to the tick box only', () => {
  it('lets a settled, unpaid row be ticked', () => {
    expect(isBulkSelectable(entry(), undefined)).toBe(true);
    expect(isBulkSelectable(entry(), { n: 0, dates: [] })).toBe(true);
  });

  it('refuses a worker with open days', () => {
    // Nobody is payable in a group until every scheduled day of theirs at that
    // company in that period is settled — the same rule /payments enforces on
    // its Outstanding tab. Their own button still works, behind a confirm step.
    expect(isBulkSelectable(entry(), { n: 2, dates: ['2026-08-30'] })).toBe(false);
  });

  it('refuses a row that has already been actioned', () => {
    expect(isBulkSelectable(entry({ payment_status: 'sent' }), null)).toBe(false);
    expect(isBulkSelectable(entry({ payment_status: 'voided' }), null)).toBe(false);
  });

  it('refuses a row with nothing to pay or no paying company', () => {
    expect(isBulkSelectable(entry({ net_disbursement: 0 }), null)).toBe(false);
    expect(isBulkSelectable(entry({ llc_id: null }), null)).toBe(false);
  });
});
