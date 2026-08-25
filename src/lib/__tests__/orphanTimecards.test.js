// ============================================================================
// Orphan timecards — the day that was PAID and rendered nowhere.
//
// THE CASE, from production (7/25–8/7/26 pay period):
//   • Filipe Naikaso holds 11 signed, approved, PAID timecards at #31 Abundant
//     Peace. The scheduling board showed 10. The Timesheets list showed 10.
//   • The missing one is 7/31/26: his card is caregiver_self, signed 8/1 08:01,
//     status paid — and the 7/31 SCHEDULE row at that home belongs to a
//     DIFFERENT caregiver, Atelaite Peti. His card even NAMES her assignment
//     (schedule_assignment_id), which is how it came to be displayed under her
//     name instead of his.
//   • Atelaite ALSO holds a paid card for 7/31 (admin_manual, no link). Two
//     people were paid for one shift, and neither screen could say so.
//
// Both new rules below are matched on the (staff, facility, date) triple and
// NEVER on timecard.schedule_assignment_id — following that link is precisely
// what called Filipe's card "scheduled" and hid it.
// ============================================================================
import { describe, it, expect } from 'vitest';
import {
  detectIssues,
  indexOrphanTimecards,
  scheduledStaffDayKeys,
  isPaidCard,
  cellKey,
  ISSUE_TYPES,
  SEVERITY,
} from '@/lib/schedulingIssues';

const FILIPE = 'staff-filipe';
const ATELAITE = 'staff-atelaite';
const HOME = 'fac-abundant-peace';

const staffById = {
  [FILIPE]: { id: FILIPE, name: 'Filipe Naikaso', status: 'active', email: 'filipe@example.com' },
  [ATELAITE]: { id: ATELAITE, name: 'Atelaite Peti', status: 'active', email: 'atelaite@example.com' },
};
const facById = { [HOME]: { id: HOME, name: 'Abundant Peace', home_number: 31 } };
const homes = [{ id: HOME, name: 'Abundant Peace', home_number: 31 }];
const days = [{ iso: '2026-07-30' }, { iso: '2026-07-31' }, { iso: '2026-08-01' }];

// 7/31 is scheduled to Atelaite; 7/30 is Filipe's own (normal) day.
const ASSIGNMENTS = [
  { id: 'sa-0730', facility_id: HOME, service_date: '2026-07-30', staff_id: FILIPE, slot: 1 },
  { id: 'sa-0731', facility_id: HOME, service_date: '2026-07-31', staff_id: ATELAITE, slot: 1 },
  { id: 'sa-0801', facility_id: HOME, service_date: '2026-08-01', staff_id: ATELAITE, slot: 1 },
];

const FILIPE_0730 = { id: 'tc-f-0730', staff_id: FILIPE, facility_id: HOME, work_date: '2026-07-30', status: 'paid', schedule_assignment_id: 'sa-0730' };
// The card at the heart of it: Filipe's, against ATELAITE's assignment.
const FILIPE_0731 = { id: 'tc-f-0731', staff_id: FILIPE, facility_id: HOME, work_date: '2026-07-31', status: 'paid', entry_source: 'caregiver_self', signature_name: 'Filipe Naikaso', schedule_assignment_id: 'sa-0731' };
const ATELAITE_0731 = { id: 'tc-a-0731', staff_id: ATELAITE, facility_id: HOME, work_date: '2026-07-31', status: 'paid', entry_source: 'admin_manual', schedule_assignment_id: null };

const run = (timecards, assignments = ASSIGNMENTS) => detectIssues({
  assignments, staffById, facById, homes, days, timecards,
});

describe('indexOrphanTimecards', () => {
  it('a card whose caregiver has no schedule row that day is an orphan', () => {
    const { orphans, orphansByCell } = indexOrphanTimecards({
      assignments: ASSIGNMENTS, timecards: [FILIPE_0730, FILIPE_0731, ATELAITE_0731], days,
    });
    expect(orphans.map(t => t.id)).toEqual(['tc-f-0731']);
    expect(orphansByCell.get(cellKey(HOME, '2026-07-31')).map(t => t.id)).toEqual(['tc-f-0731']);
  });

  it('does NOT follow schedule_assignment_id — someone else’s shift is not this caregiver’s', () => {
    // The only thing making Filipe's 7/31 card look scheduled is the link to
    // Atelaite's row. If that ever counts, the card disappears again.
    expect(FILIPE_0731.schedule_assignment_id).toBe('sa-0731');
    const { orphans } = indexOrphanTimecards({ assignments: ASSIGNMENTS, timecards: [FILIPE_0731], days });
    expect(orphans).toHaveLength(1);
  });

  it('a normal scheduled day is never an orphan', () => {
    const { orphans } = indexOrphanTimecards({ assignments: ASSIGNMENTS, timecards: [FILIPE_0730, ATELAITE_0731], days });
    expect(orphans).toHaveLength(0);
  });

  it('ignores cards outside the visible days, and cards missing a key part', () => {
    const outside = { id: 'tc-x', staff_id: FILIPE, facility_id: HOME, work_date: '2026-08-09', status: 'paid' };
    const broken = { id: 'tc-y', staff_id: null, facility_id: HOME, work_date: '2026-07-31', status: 'paid' };
    const { orphans } = indexOrphanTimecards({ assignments: ASSIGNMENTS, timecards: [outside, broken], days });
    expect(orphans).toHaveLength(0);
  });

  it('an unlinked (source_name only) schedule row cannot vouch for a card', () => {
    const unlinked = [{ id: 'sa-z', facility_id: HOME, service_date: '2026-07-31', staff_id: null, source_name: 'Filipe Naikaso' }];
    expect(scheduledStaffDayKeys(unlinked).size).toBe(0);
    const { orphans } = indexOrphanTimecards({ assignments: unlinked, timecards: [FILIPE_0731], days });
    expect(orphans).toHaveLength(1);
  });
});

describe('UNSCHEDULED TIMECARD (payroll)', () => {
  it('flags Filipe’s 7/31 card on the Abundant Peace cell', () => {
    const { issues, cellIssues, staffIssueTypes } = run([FILIPE_0730, FILIPE_0731, ATELAITE_0731]);
    const flag = issues.find(i => i.type === 'unscheduled_timecard');
    expect(flag).toBeTruthy();
    expect(flag.staffId).toBe(FILIPE);
    expect(flag.serviceDate).toBe('2026-07-31');
    expect(flag.jumpCell).toBe(cellKey(HOME, '2026-07-31'));
    expect(flag.title).toBe('Filipe Naikaso');
    expect(flag.detail).toContain('never scheduled');
    expect(cellIssues.get(cellKey(HOME, '2026-07-31')).some(e => e.type === 'unscheduled_timecard' && e.staffId === FILIPE)).toBe(true);
    expect([...staffIssueTypes[FILIPE]]).toContain('unscheduled_timecard');
  });

  it('is payroll tier (amber), and only ONE is raised for this period', () => {
    expect(ISSUE_TYPES.unscheduled_timecard.severity).toBe('payroll');
    expect(SEVERITY.payroll.tone).toBe('amber');
    const { issues } = run([FILIPE_0730, FILIPE_0731, ATELAITE_0731]);
    expect(issues.filter(i => i.type === 'unscheduled_timecard')).toHaveLength(1);
  });

  it('raises nothing when every card sits on its own schedule row', () => {
    const { issues } = run([FILIPE_0730]);
    expect(issues.filter(i => i.type === 'unscheduled_timecard')).toHaveLength(0);
  });

  it('is opt-in: with no timecards passed, neither new rule runs', () => {
    const { issues } = detectIssues({ assignments: ASSIGNMENTS, staffById, facById, homes, days });
    expect(issues.some(i => i.type === 'unscheduled_timecard' || i.type === 'double_paid_shift')).toBe(false);
  });

  it('removing the schedule row does not hide the timecard — it surfaces it', () => {
    // The board must never lose a card because a shift was deleted.
    const { orphans } = indexOrphanTimecards({ assignments: [], timecards: [FILIPE_0730], days });
    expect(orphans.map(t => t.id)).toEqual(['tc-f-0730']);
    const { issues } = run([FILIPE_0730], []);
    expect(issues.filter(i => i.type === 'unscheduled_timecard')).toHaveLength(1);
  });
});

describe('TWO PEOPLE PAID FOR ONE SHIFT (blocking)', () => {
  it('names BOTH caregivers on 7/31 at Abundant Peace', () => {
    const { issues, cellIssues } = run([FILIPE_0730, FILIPE_0731, ATELAITE_0731]);
    const dbl = issues.find(i => i.type === 'double_paid_shift');
    expect(dbl).toBeTruthy();
    expect(dbl.severity).toBe('blocking');
    expect(SEVERITY.blocking.tone).toBe('red');
    expect(dbl.serviceDate).toBe('2026-07-31');
    expect(dbl.title).toContain('Filipe Naikaso');
    expect(dbl.title).toContain('Atelaite Peti');
    expect(dbl.detail).toContain('Atelaite Peti (scheduled)');
    expect(dbl.detail).toContain('Filipe Naikaso');
    // Both caregivers' chips carry the warning, so either one is a way in.
    const entries = cellIssues.get(cellKey(HOME, '2026-07-31')).filter(e => e.type === 'double_paid_shift');
    expect(entries.map(e => e.staffId).sort()).toEqual([ATELAITE, FILIPE].sort());
  });

  it('does not fire when only the unscheduled caregiver was paid', () => {
    // Filipe paid, Atelaite has no card: one payment, not two. The unscheduled
    // flag still stands on its own.
    const { issues } = run([FILIPE_0731]);
    expect(issues.filter(i => i.type === 'double_paid_shift')).toHaveLength(0);
    expect(issues.filter(i => i.type === 'unscheduled_timecard')).toHaveLength(1);
  });

  it('does not fire for two SCHEDULED caregivers at a two-caregiver home', () => {
    const twoUp = [
      { id: 'sa-a', facility_id: HOME, service_date: '2026-07-31', staff_id: ATELAITE, slot: 1 },
      { id: 'sa-b', facility_id: HOME, service_date: '2026-07-31', staff_id: FILIPE, slot: 2 },
    ];
    const cards = [ATELAITE_0731, { ...FILIPE_0731, schedule_assignment_id: 'sa-b' }];
    const { issues } = run(cards, twoUp);
    expect(issues.filter(i => i.type === 'double_paid_shift')).toHaveLength(0);
  });

  it('a card still awaiting approval is not a payment', () => {
    const pending = { ...FILIPE_0731, status: 'pending' };
    expect(isPaidCard(pending)).toBe(false);
    expect(isPaidCard(FILIPE_0731)).toBe(true);
    expect(isPaidCard({ ...FILIPE_0731, status: 'APPROVED' })).toBe(true);
    const { issues } = run([pending, ATELAITE_0731]);
    expect(issues.filter(i => i.type === 'double_paid_shift')).toHaveLength(0);
    // …but the day still reads as worked-without-a-shift.
    expect(issues.filter(i => i.type === 'unscheduled_timecard')).toHaveLength(1);
  });

  it('outranks every other flag in the Needs-attention order', () => {
    expect(SEVERITY[ISSUE_TYPES.double_paid_shift.severity].rank).toBe(0);
    expect(ISSUE_TYPES.double_paid_shift.order).toBeLessThan(ISSUE_TYPES.unscheduled_timecard.order);
  });
});
