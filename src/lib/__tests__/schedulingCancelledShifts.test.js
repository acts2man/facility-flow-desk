import { describe, it, expect } from 'vitest';
import {
  detectIssues, shiftIsWork, isCancelledShift, cellKey,
} from '@/lib/schedulingIssues';

// ============================================================================
// /scheduling counted CANCELLED shifts in every issue detector.
//
// The real incident (verified against production on 2026-08-22): 249 shifts
// were cancelled after an accidental Copy Forward landed on the wrong pay
// period, reversed at owner direction, each row carrying a note that says so.
// The board went on reading them as live work:
//
//   Aug 8 – Aug 21   Double-booked showed 60.  TRUE figure: 1.
//   Aug 22 – Sep 4   Double-booked showed ~29. TRUE figure: 0.
//   "No link issued (119)" was almost entirely cancelled rows, which correctly
//   have no link and never will.
//
// Same bug class as PR #610 and PR #656: a screen INFERRING state from missing
// data instead of READING the recorded one. schedule_assignment.status is on
// the row.
// ============================================================================

const day = (iso) => ({ iso });
const range = (startISO, n) => {
  const [Y, M, D] = startISO.split('-').map(Number);
  return Array.from({ length: n }, (_, i) => {
    const dt = new Date(Date.UTC(Y, M - 1, D + i));
    return day(dt.toISOString().slice(0, 10));
  });
};
let AID = 0;
const asg = (facility_id, service_date, staff_id, extra = {}) => ({
  id: `a${++AID}`, facility_id, service_date, staff_id: staff_id || null,
  status: 'scheduled', ...extra,
});
const cancelled = (facility_id, service_date, staff_id, extra = {}) =>
  asg(facility_id, service_date, staff_id, { status: 'cancelled', ...extra });

const HOMES = [
  { id: 'f1', home_number: '1', name: 'Alpha' },
  { id: 'f2', home_number: '2', name: 'Bravo' },
];
const FAC = { f1: { name: 'Alpha', home_number: '1' }, f2: { name: 'Bravo', home_number: '2' } };
const STAFF = {
  s1: { id: 's1', name: 'Dana', status: 'active', email: 'd@x.com' },
  s2: { id: 's2', name: 'Ravi', status: 'active', email: 'r@x.com' },
};
const RATED = new Set(['s1', 's2']);

const detect = (assignments, days, over = {}) => detectIssues({
  assignments, staffById: STAFF, facById: FAC, homes: HOMES, days,
  staffWithPayRate: RATED, ...over,
});

describe('isCancelledShift — reads the recorded status, never infers it', () => {
  it('reads the spelling production actually holds', () => {
    expect(isCancelledShift({ status: 'cancelled' })).toBe(true);
  });

  // Production holds only 'cancelled' (238 rows against 15,640 'scheduled'),
  // but mis-reading a spelling costs a home reading covered when it is empty.
  it('accepts the single-l spelling and tolerates casing and padding', () => {
    expect(isCancelledShift({ status: 'canceled' })).toBe(true);
    expect(isCancelledShift({ status: ' Cancelled ' })).toBe(true);
    expect(isCancelledShift('CANCELLED')).toBe(true);
  });

  it('never reports cancelled for a live, missing or unreadable status', () => {
    expect(isCancelledShift({ status: 'scheduled' })).toBe(false);
    expect(isCancelledShift({})).toBe(false);
    expect(isCancelledShift(null)).toBe(false);
  });
});

describe('shiftIsWork — the one predicate every detector filters on', () => {
  const row = { id: 'a', staff_id: 's1', facility_id: 'f1', service_date: '2026-08-20' };
  const key = 's1|f1|2026-08-20';

  it('a live shift is always work', () => {
    expect(shiftIsWork({ ...row, status: 'scheduled' }, new Set())).toBe(true);
  });

  it('a cancelled shift with no timecard is not work', () => {
    expect(shiftIsWork({ ...row, status: 'cancelled' }, new Set())).toBe(false);
  });

  // The work happened. It still has to be reviewed and it still has to pay.
  it('a cancelled shift WITH a timecard is still work', () => {
    expect(shiftIsWork({ ...row, status: 'cancelled' }, new Set([key]))).toBe(true);
  });

  // 'cancelled' is a recorded fact; the timecard is the exception that
  // reinstates it. An exception we cannot see yet is not assumed.
  it('honours the recorded cancellation when the timecard read has not landed', () => {
    expect(shiftIsWork({ ...row, status: 'cancelled' }, null)).toBe(false);
    expect(shiftIsWork({ ...row, status: 'scheduled' }, null)).toBe(true);
  });
});

describe('detectIssues — DOUBLE-BOOKED ignores cancelled shifts', () => {
  // The exact production shape: one caregiver, one day, one LIVE shift and one
  // CANCELLED shift at another home. Before the fix this read as a conflict; it
  // is not one, and it was 59 of the 60 the board showed for Aug 8–21.
  it('a live shift plus a cancelled shift at another home is not a conflict', () => {
    const days = range('2026-08-20', 1);
    const { issues, summary } = detect(
      [asg('f1', '2026-08-20', 's1'), cancelled('f2', '2026-08-20', 's1')],
      days,
    );
    expect(issues.filter((i) => i.type === 'double_booked')).toHaveLength(0);
    expect(summary.cancelledExcluded).toBe(1);
  });

  // Donnovan Williams Sr, Aug 20: #11 Loving Legacy Senior Care II AND
  // #7 Sacramento Senior Living III. Both rows live. He cannot work two 24-hour
  // live-in shifts, so this one is REAL and must survive the fix.
  it('two LIVE shifts at different homes on one day are still a conflict', () => {
    const days = range('2026-08-20', 1);
    const { issues } = detect(
      [asg('f1', '2026-08-20', 's1'), asg('f2', '2026-08-20', 's1')],
      days,
    );
    expect(issues.filter((i) => i.type === 'double_booked')).toHaveLength(1);
  });

  // A cancelled shift that was actually worked and submitted is real work, so a
  // genuine conflict against it must still surface.
  it('a cancelled shift WITH a timecard can still conflict with a live one', () => {
    const days = range('2026-08-20', 1);
    const rows = [asg('f1', '2026-08-20', 's1'), cancelled('f2', '2026-08-20', 's1')];
    const { issues } = detect(rows, days, {
      timecardKeys: new Set(['s1|f2|2026-08-20']),
    });
    expect(issues.filter((i) => i.type === 'double_booked')).toHaveLength(1);
  });
});

describe('detectIssues — NO LINK ISSUED ignores cancelled shifts', () => {
  // "No link issued (119)" was almost entirely cancelled rows. They correctly
  // have no link and never will: nobody is going to work them.
  it('does not ask for a link on a cancelled shift', () => {
    const days = range('2026-08-20', 1);
    const started = { shift_start: '2026-08-20T14:00:00Z' };
    const nowMs = Date.parse('2026-08-20T18:00:00Z');
    const { issues } = detect(
      [cancelled('f1', '2026-08-20', 's1', started)],
      days,
      { timesheetLinks: {}, timecardKeys: new Set(), nowMs },
    );
    expect(issues.filter((i) => i.type === 'no_link_issued')).toHaveLength(0);
  });

  it('still asks for a link on an identical LIVE shift', () => {
    const days = range('2026-08-20', 1);
    const started = { shift_start: '2026-08-20T14:00:00Z' };
    const nowMs = Date.parse('2026-08-20T18:00:00Z');
    const { issues } = detect(
      [asg('f1', '2026-08-20', 's1', started)],
      days,
      { timesheetLinks: {}, timecardKeys: new Set(), nowMs },
    );
    expect(issues.filter((i) => i.type === 'no_link_issued')).toHaveLength(1);
  });
});

describe('detectIssues — the whole-person payroll rules ignore cancelled shifts', () => {
  const days = range('2026-08-20', 1);
  const noEmail = { s3: { id: 's3', name: 'Pio', status: 'active', email: '' } };

  it('a caregiver whose only shift is cancelled raises no payroll flag', () => {
    const { issues } = detectIssues({
      assignments: [cancelled('f1', '2026-08-20', 's3')],
      staffById: noEmail, facById: FAC, homes: HOMES, days,
      staffWithPayRate: new Set(),
    });
    expect(issues.filter((i) => i.type === 'no_email')).toHaveLength(0);
    expect(issues.filter((i) => i.type === 'no_pay_rate')).toHaveLength(0);
  });

  it('and is reported as AVAILABLE — they are not scheduled', () => {
    const { availableStaffIds } = detectIssues({
      assignments: [cancelled('f1', '2026-08-20', 's3')],
      staffById: noEmail, facById: FAC, homes: HOMES, days,
      staffWithPayRate: new Set(),
      activeStaff: [{ id: 's3', name: 'Pio' }],
    });
    expect(availableStaffIds).toEqual(['s3']);
  });
});

describe('detectIssues — INACTIVE SCHEDULED ignores cancelled shifts', () => {
  const days = range('2026-08-20', 1);
  const staffById = { s9: { id: 's9', name: 'Una', status: 'inactive', email: 'u@x.com' } };

  it('a cancelled shift for an inactive caregiver is nothing to clean up', () => {
    const { issues } = detectIssues({
      assignments: [cancelled('f1', '2026-08-20', 's9')],
      staffById, facById: FAC, homes: HOMES, days, staffWithPayRate: new Set(['s9']),
    });
    expect(issues.filter((i) => i.type === 'inactive_scheduled')).toHaveLength(0);
  });

  it('a LIVE shift for an inactive caregiver still is', () => {
    const { issues } = detectIssues({
      assignments: [asg('f1', '2026-08-20', 's9')],
      staffById, facById: FAC, homes: HOMES, days, staffWithPayRate: new Set(['s9']),
    });
    expect(issues.filter((i) => i.type === 'inactive_scheduled')).toHaveLength(1);
  });
});

describe('detectIssues — NON-STANDARD HOURS ignores cancelled shifts', () => {
  const days = range('2026-08-20', 1);
  // 11:00 AM Pacific start (18:00Z), standard 06:59 next-day end.
  const odd = { shift_start: '2026-08-20T18:00:00Z', shift_end: '2026-08-21T13:59:00Z' };

  it('a cancelled off-standard shift leaves nobody unstaffed', () => {
    const { issues } = detect([cancelled('f1', '2026-08-20', 's1', odd)], days);
    expect(issues.filter((i) => i.type === 'non_standard_hours')).toHaveLength(0);
  });

  it('a LIVE off-standard shift still surfaces', () => {
    const { issues } = detect([asg('f1', '2026-08-20', 's1', odd)], days);
    expect(issues.filter((i) => i.type === 'non_standard_hours')).toHaveLength(1);
  });
});

describe('detectIssues — LONG STRETCH ignores cancelled shifts', () => {
  it('20 cancelled days in a row is not 20 days without a day off', () => {
    const days = range('2026-08-01', 20);
    const rows = days.map((d) => cancelled('f1', d.iso, 's1'));
    const { issues } = detect(rows, days);
    expect(issues.filter((i) => i.type === 'long_stretch')).toHaveLength(0);
  });

  it('20 LIVE days in a row still is', () => {
    const days = range('2026-08-01', 20);
    const rows = days.map((d) => asg('f1', d.iso, 's1'));
    const { issues } = detect(rows, days);
    expect(issues.filter((i) => i.type === 'long_stretch')).toHaveLength(1);
  });
});

describe('detectIssues — COVERAGE never counts a cancelled shift as coverage', () => {
  // THE point of the fix. A silent 100% on a home with nobody live on it is
  // worse than the bug being fixed.
  it('a home whose only caregiver that day was cancelled reads UNCOVERED', () => {
    const days = range('2026-08-20', 1);
    const { issues, cellIssues, summary } = detect(
      [cancelled('f1', '2026-08-20', 's1'), asg('f2', '2026-08-20', 's2')],
      days,
    );
    expect(issues.filter((i) => i.type === 'uncovered')).toHaveLength(1);
    expect(cellIssues.get(cellKey('f1', '2026-08-20')).some((e) => e.type === 'uncovered')).toBe(true);
    // Both sides: the denominator is homes × days and never moved; only the
    // covered side was inflated.
    expect(summary.totalHomeDays).toBe(2);
    expect(summary.coveredHomeDays).toBe(1);
    expect(summary.uncoveredCount).toBe(1);
    expect(summary.coveragePct).toBe(50);
  });

  it('a cancelled shift that WAS worked (timecard) still covers its home', () => {
    const days = range('2026-08-20', 1);
    const { summary } = detect(
      [cancelled('f1', '2026-08-20', 's1'), asg('f2', '2026-08-20', 's2')],
      days,
      { timecardKeys: new Set(['s1|f1|2026-08-20']) },
    );
    expect(summary.uncoveredCount).toBe(0);
    expect(summary.coveragePct).toBe(100);
  });
});

describe('detectIssues — the Issues total and the excluded count', () => {
  it('cancelled rows drop out of the Issues total', () => {
    const days = range('2026-08-20', 1);
    const rows = [
      asg('f1', '2026-08-20', 's1'),
      cancelled('f2', '2026-08-20', 's1'),   // would have been a double-booking
      asg('f2', '2026-08-20', 's2'),
    ];
    const { summary } = detect(rows, days);
    expect(summary.issuesCount).toBe(0);
    expect(summary.cancelledExcluded).toBe(1);
  });

  // The regression guard that matters most: a period with no cancelled shifts
  // must be unchanged in every single number.
  it('a period with NO cancelled shifts is completely unchanged', () => {
    const days = range('2026-08-20', 1);
    const rows = [asg('f1', '2026-08-20', 's1'), asg('f2', '2026-08-20', 's1')];
    const { issues, summary } = detect(rows, days);
    expect(issues.filter((i) => i.type === 'double_booked')).toHaveLength(1);
    expect(summary.cancelledExcluded).toBe(0);
    expect(summary.coveragePct).toBe(100);
    expect(summary.uncoveredCount).toBe(0);
    expect(summary.issuesCount).toBe(1);
  });

  // A row with no status at all (an old import, a partial select) must never be
  // silently dropped — unknown is not cancelled.
  it('a row with no status is treated as live', () => {
    const days = range('2026-08-20', 1);
    const rows = [
      { id: 'x1', facility_id: 'f1', service_date: '2026-08-20', staff_id: 's1' },
      { id: 'x2', facility_id: 'f2', service_date: '2026-08-20', staff_id: 's1' },
    ];
    const { issues, summary } = detect(rows, days);
    expect(issues.filter((i) => i.type === 'double_booked')).toHaveLength(1);
    expect(summary.cancelledExcluded).toBe(0);
  });
});
