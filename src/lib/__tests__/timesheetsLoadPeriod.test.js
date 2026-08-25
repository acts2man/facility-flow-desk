// ============================================================================
// loadPeriod is TIMECARD-FIRST.
//
// It used to be `shifts.map(...)`: one row per schedule_assignment with a card
// hung off it. A timecard the schedule could not account for therefore rendered
// NOWHERE, and a card whose schedule_assignment_id pointed at somebody else's
// row rendered under THAT person's name.
//
// The fixture below is the production 7/31/26 case at #31 Abundant Peace,
// reduced: Filipe Naikaso's paid card names Atelaite Peti's assignment, and
// Atelaite holds her own unlinked paid card for the same day. Before this change
// the list showed ONE row for that home-day (Atelaite's name, Filipe's card) —
// so searching "Filipe" returned 10 of his 11 days, and Atelaite's own card was
// not on screen at all.
// ============================================================================
import { describe, it, expect, vi, afterEach } from 'vitest';

const HOME = 'fac-31';
const FILIPE = 'staff-filipe';
const ATELAITE = 'staff-atelaite';
const PERIOD = ['2026-07-30', '2026-08-01'];

// 7/30 Filipe (his own row), 7/31 Atelaite, 8/1 Atelaite (nobody submitted).
const SHIFTS = [
  { id: 'sa-0730', facility_id: HOME, service_date: '2026-07-30', staff_id: FILIPE, status: 'scheduled', shift_start: '2026-07-30T14:00:00Z', shift_end: '2026-07-31T13:59:00Z' },
  { id: 'sa-0731', facility_id: HOME, service_date: '2026-07-31', staff_id: ATELAITE, status: 'scheduled', shift_start: '2026-07-31T14:00:00Z', shift_end: '2026-08-01T13:59:00Z' },
  { id: 'sa-0801', facility_id: HOME, service_date: '2026-08-01', staff_id: ATELAITE, status: 'scheduled', shift_start: '2026-08-01T14:00:00Z', shift_end: '2026-08-02T13:59:00Z' },
];
const CARDS = [
  { id: 'tc-f-0730', staff_id: FILIPE, facility_id: HOME, work_date: '2026-07-30', status: 'paid', entry_source: 'caregiver_self', signature_name: 'Filipe Naikaso', signed_at: '2026-07-31T15:01:00Z', schedule_assignment_id: 'sa-0730' },
  { id: 'tc-f-0731', staff_id: FILIPE, facility_id: HOME, work_date: '2026-07-31', status: 'paid', entry_source: 'caregiver_self', signature_name: 'Filipe Naikaso', signed_at: '2026-08-01T15:01:00Z', schedule_assignment_id: 'sa-0731' },
  { id: 'tc-a-0731', staff_id: ATELAITE, facility_id: HOME, work_date: '2026-07-31', status: 'paid', entry_source: 'admin_manual', schedule_assignment_id: null },
];

// Mutable so a test can take the schedule away and prove the timecard survives.
const db = { shifts: SHIFTS, cards: CARDS };

vi.mock('@/api/base44Client', () => ({
  base44: {
    entities: {
      ScheduleAssignment: { filter: async () => db.shifts },
      Timecard: { filter: async () => db.cards },
      Facility: { list: async () => [{ id: HOME, display_name: 'Abundant Peace', llc_id: 'LLC-0031', break_count: 3 }] },
      Staff: {
        list: async () => [
          { id: FILIPE, first_name: 'Filipe', last_name: 'Naikaso', contact_email: 'filipe@example.com' },
          { id: ATELAITE, first_name: 'Atelaite', last_name: 'Peti', contact_email: 'atelaite@example.com' },
        ],
      },
      LlcSender: { list: async () => [{ llc_id: 'LLC-0031', display_name: 'Abundant Peace LLC', doc_noun: 'Timesheet', from_address: 'timesheets@example.com' }] },
      TimesheetLink: { filter: async () => [] },
    },
  },
}));

import { loadPeriod, countDueStates, isChaseable } from '@/lib/timesheetsData';

afterEach(() => { db.shifts = SHIFTS; db.cards = CARDS; });

const load = () => loadPeriod(...PERIOD);
const forStaff = (rows, id) => rows.filter(r => r.staffId === id);

describe('loadPeriod — every timecard gets its own row', () => {
  it('Filipe’s 7/31 card appears under HIS name, not the scheduled caregiver’s', async () => {
    const { rows } = await load();
    const filipe = forStaff(rows, FILIPE);
    expect(filipe.map(r => r.workDate).sort()).toEqual(['2026-07-30', '2026-07-31']);
    const row = filipe.find(r => r.workDate === '2026-07-31');
    expect(row.caregiverName).toBe('Filipe Naikaso');
    expect(row.tc.id).toBe('tc-f-0731');
    expect(row.statusKey).toBe('approved'); // paid
  });

  it('a caregiver-name filter finds every card that person signed', async () => {
    const { rows } = await load();
    // Exactly what the screen's filter does.
    const hits = rows.filter(r => r.caregiverName.toLowerCase().includes('filipe'));
    expect(hits).toHaveLength(2);
    expect(hits.every(r => r.tc)).toBe(true);
  });

  it('says whose shift the card was submitted against', async () => {
    const { rows } = await load();
    const row = forStaff(rows, FILIPE).find(r => r.workDate === '2026-07-31');
    expect(row.scheduledForName).toBe('Atelaite Peti');
    // The shift is real, so the span is still shown — noShift is for cards with
    // no schedule row at all.
    expect(row.noShift).toBe(false);
    expect(row.scheduledStart).toBe('2026-07-31T14:00:00Z');
  });

  it('Atelaite’s own unlinked card is no longer swallowed by Filipe’s', async () => {
    const { rows } = await load();
    const hers = forStaff(rows, ATELAITE).find(r => r.workDate === '2026-07-31');
    expect(hers).toBeTruthy();
    expect(hers.tc.id).toBe('tc-a-0731');
    expect(hers.source).toBe('admin_manual');
  });

  it('a shift nobody submitted against is still on the chase list', async () => {
    const { rows } = await load();
    const missing = rows.filter(r => !r.tc);
    expect(missing.map(r => r.workDate)).toEqual(['2026-08-01']);
    expect(missing[0].assignmentId).toBe('sa-0801');
    expect(missing[0].statusKey).toBe('not_submitted');
  });

  it('rows carry a unique key and never pass a timecard id off as an assignment id', async () => {
    const { rows } = await load();
    const keys = rows.map(r => r.rowKey);
    expect(new Set(keys).size).toBe(keys.length);
    const cardIds = new Set(CARDS.map(c => c.id));
    // timecardReject issues a correction link against row.assignmentId — a
    // timecard id there would aim it at a shift that does not exist.
    rows.forEach(r => expect(cardIds.has(r.assignmentId)).toBe(false));
  });

  it('the arithmetic still closes: expected = submitted + owed', async () => {
    const { rows, summary } = await load();
    expect(rows).toHaveLength(4); // 3 cards + 1 unsubmitted shift
    expect(summary.submitted).toBe(3);
    expect(summary.owed).toBe(1);
    expect(summary.expected).toBe(summary.submitted + summary.owed);
    expect(summary.unscheduledCards).toBe(0); // both 7/31 cards resolve to a shift
  });

  it('a normal scheduled + submitted day is unchanged', async () => {
    const { rows } = await load();
    const normal = forStaff(rows, FILIPE).find(r => r.workDate === '2026-07-30');
    expect(normal.assignmentId).toBe('sa-0730');
    expect(normal.homeName).toBe('Abundant Peace');
    expect(normal.llcName).toBe('Abundant Peace LLC');
    expect(normal.noShift).toBe(false);
    expect(normal.scheduledForName).toBeNull();
    expect(normal.tcMatch).toBe('assignment');
    expect(normal.cancelled).toBe(false);
    expect(normal.linkState).toBeTruthy(); // the shift was looked up; no link → "Not sent"
  });
});

describe('loadPeriod — a card with no schedule row at all', () => {
  it('still appears, reads "Not scheduled", and carries the no-shift flag', async () => {
    db.shifts = [];
    const { rows, summary } = await load();
    expect(rows).toHaveLength(3);              // the three cards, nothing dropped
    expect(rows.every(r => r.tc)).toBe(true);
    expect(rows.every(r => r.noShift)).toBe(true);
    expect(rows.every(r => r.assignmentId === null)).toBe(true);
    expect(rows.every(r => r.scheduledStart === null)).toBe(true);
    // Unknown, never a false "Not sent": no shift means no link was ever due.
    expect(rows.every(r => r.linkState === null)).toBe(true);
    // The reviewer's amber "No scheduled shift" flag is the STRICTER test: it
    // fires only for a card that names no shift at all. A card still pointing at
    // a deleted assignment shows "Not scheduled" without asserting the flag.
    expect(rows.find(r => r.tc.id === 'tc-a-0731').attention.noShift).toBe(true);
    expect(rows.find(r => r.tc.id === 'tc-f-0731').attention?.noShift ?? false).toBe(false);
    expect(summary.unscheduledCards).toBe(3);
    expect(summary.submitted).toBe(3);
    expect(summary.owed).toBe(0);
  });

  it('removing ONE schedule row does not hide its timecard', async () => {
    db.shifts = SHIFTS.filter(s => s.id !== 'sa-0730');
    const { rows } = await load();
    const row = rows.find(r => r.tc?.id === 'tc-f-0730');
    expect(row).toBeTruthy();
    expect(row.caregiverName).toBe('Filipe Naikaso');
    expect(row.noShift).toBe(true);
    expect(row.assignmentId).toBeNull();
  });
});

// ── COMPOSITION WITH WHAT MERGED WHILE THIS SAT OPEN ────────────────────────
// PR #671 split the owed rows three ways (past due / in progress / not due yet)
// and made the chase list read shift_start / shift_end. PR #656 stopped counting
// cancelled shifts as outstanding. A timecard-first list must not disturb either:
// every row this change ADDS carries a timecard, and both of those read only rows
// that do NOT.
describe('loadPeriod — the due-state split and the cancelled rule are untouched', () => {
  // A moment after 8/1's shift has ended, so all three fixture shifts are past.
  const AFTER_ALL = Date.parse('2026-08-03T00:00:00Z');

  it('orphan card rows never reach the due-state counts', async () => {
    db.shifts = [SHIFTS[0], SHIFTS[2]];  // 7/31 has no schedule row at all
    const { rows } = await load();
    // Three cards + the unsubmitted 8/1 shift.
    expect(rows.filter(r => r.noShift)).toHaveLength(2);
    const counts = countDueStates(rows, AFTER_ALL);
    // Only sa-0801 is owed. The two orphan cards are days already accounted for.
    expect(counts).toEqual({ owed: 1, pastDue: 1, inProgress: 0, notDueYet: 0 });
  });

  it('a shift that has not started is still not chaseable, card rows or not', async () => {
    const { rows } = await load();
    const owed = rows.find(r => !r.tc);
    expect(owed.workDate).toBe('2026-08-01');
    expect(isChaseable(owed, Date.parse('2026-07-31T00:00:00Z'))).toBe(false); // not started
    expect(isChaseable(owed, AFTER_ALL)).toBe(true);                           // ended
  });

  it('a signed card on a CANCELLED shift still shows, and still is not owed', async () => {
    db.shifts = [{ ...SHIFTS[0], status: 'cancelled', note: 'duplicate day' }];
    db.cards = [CARDS[0]];
    const { rows, summary } = await load();
    // The work happened and was signed for — the row must not vanish.
    expect(rows).toHaveLength(1);
    expect(rows[0].cancelled).toBe(true);
    expect(rows[0].tc.id).toBe('tc-f-0730');
    // ...but a cancelled day nobody owes a timesheet for is not outstanding work.
    expect(summary.owed).toBe(0);
    expect(isChaseable(rows[0], AFTER_ALL)).toBe(false);
    expect(countDueStates(rows, AFTER_ALL).owed).toBe(0);
  });
});
