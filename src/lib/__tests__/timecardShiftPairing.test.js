import { describe, it, expect, vi } from 'vitest';

// The pairing helpers are pure, but the module imports the Supabase-backed
// client at load time — stub it out.
vi.mock('@/api/base44Client', () => ({ base44: {} }));

import {
  pairTimecardsToShifts,
  assignmentForTimecard,
  timecardHasNoShift,
  timecardKey,
  computeAttention,
  deriveStatus,
  isDuplicateTimecardError,
} from '@/lib/timesheetsData';

// A shift and the office-entered card for it. `schedule_assignment_id: null` is
// the orphan the office used to create by hand: approved, paid, real — and
// invisible to a screen that only pairs on the link.
const SHIFT = {
  id: 'sa-1', staff_id: 'st-1', facility_id: 'fac-1', service_date: '2026-08-01',
  shift_start: '2026-08-01T07:00:00-07:00', shift_end: '2026-08-02T06:59:00-07:00',
};
const ORPHAN = {
  id: 'tc-1', staff_id: 'st-1', facility_id: 'fac-1', work_date: '2026-08-01',
  schedule_assignment_id: null, status: 'paid', entry_source: 'admin_manual',
};

// Count what /timesheets calls "Not submitted": a shift row with no timecard.
const unsubmitted = (shifts, cards) => {
  const pairs = pairTimecardsToShifts(shifts, cards);
  return shifts.filter((s) => !pairs.get(s.id)?.tc).length;
};

describe('pairTimecardsToShifts — orphan timecards must not read "Not submitted"', () => {
  it('pairs a NULL schedule_assignment_id card to the shift with the same staff/facility/date', () => {
    const pairs = pairTimecardsToShifts([SHIFT], [ORPHAN]);
    expect(pairs.get('sa-1').tc).toBe(ORPHAN);
    expect(pairs.get('sa-1').matchedBy).toBe('work_date');
  });

  it('an orphan card does NOT count as unsubmitted', () => {
    expect(unsubmitted([SHIFT], [ORPHAN])).toBe(0);
    // and the shift genuinely without a card still does
    expect(unsubmitted([SHIFT], [])).toBe(1);
  });

  it('the paired orphan reads as a real status, never "Not submitted"', () => {
    const pairs = pairTimecardsToShifts([SHIFT], [ORPHAN]);
    const status = deriveStatus(pairs.get('sa-1').tc);
    expect(status.key).toBe('approved');
    expect(status.label).not.toBe('Not submitted');
  });

  it('Gabriela Enriquez Jul 25 + Aug 1: repaired (linked) cards pair by id, and are office-entered', () => {
    const shifts = [
      { id: 'sa-jul25', staff_id: 'gabriela', facility_id: 'fac-a', service_date: '2026-07-25' },
      { id: 'sa-aug01', staff_id: 'gabriela', facility_id: 'fac-b', service_date: '2026-08-01' },
    ];
    const cards = [
      { id: 'tc-jul25', staff_id: 'gabriela', facility_id: 'fac-a', work_date: '2026-07-25', schedule_assignment_id: 'sa-jul25', status: 'paid', entry_source: 'admin_manual' },
      { id: 'tc-aug01', staff_id: 'gabriela', facility_id: 'fac-b', work_date: '2026-08-01', schedule_assignment_id: 'sa-aug01', status: 'paid', entry_source: 'admin_manual' },
    ];
    const pairs = pairTimecardsToShifts(shifts, cards);
    expect(pairs.get('sa-jul25').matchedBy).toBe('assignment');
    expect(pairs.get('sa-aug01').matchedBy).toBe('assignment');
    expect(unsubmitted(shifts, cards)).toBe(0);
    // office-entered, not caregiver-submitted
    cards.forEach((c) => expect(c.entry_source).toBe('admin_manual'));
  });

  it('a linked card claims its own shift even when its staff_id is a DIFFERENT caregiver (shift coverage)', () => {
    // Deaja was scheduled; Shanice covered and submitted through the link.
    const shift = { id: 'sa-cover', staff_id: 'deaja', facility_id: 'fac-1', service_date: '2026-08-04' };
    const card = { id: 'tc-cover', staff_id: 'shanice', facility_id: 'fac-1', work_date: '2026-08-04', schedule_assignment_id: 'sa-cover', status: 'paid', entry_source: 'caregiver_self' };
    const pairs = pairTimecardsToShifts([shift], [card]);
    expect(pairs.get('sa-cover').tc).toBe(card);
    expect(pairs.get('sa-cover').matchedBy).toBe('assignment');
    expect(unsubmitted([shift], [card])).toBe(0);
  });

  it('a linked card is never re-matched by triple onto some other shift', () => {
    const shiftA = { id: 'sa-a', staff_id: 'st-1', facility_id: 'fac-1', service_date: '2026-08-01' };
    const shiftB = { id: 'sa-b', staff_id: 'st-1', facility_id: 'fac-1', service_date: '2026-08-01' };
    const linkedToA = { id: 'tc-a', staff_id: 'st-1', facility_id: 'fac-1', work_date: '2026-08-01', schedule_assignment_id: 'sa-a' };
    const pairs = pairTimecardsToShifts([shiftA, shiftB], [linkedToA]);
    expect(pairs.get('sa-a').tc).toBe(linkedToA);
    expect(pairs.get('sa-b').tc).toBeNull();
  });

  it('an UNLINKED card covers both halves of a double shift (one card is all the DB allows)', () => {
    // UNIQUE (staff_id, facility_id, work_date) means two schedule_assignments on
    // one day share a single timecard. Consuming it on the first would invent a
    // phantom missing timesheet for the second.
    const shiftA = { id: 'sa-a', staff_id: 'st-1', facility_id: 'fac-1', service_date: '2026-08-01' };
    const shiftB = { id: 'sa-b', staff_id: 'st-1', facility_id: 'fac-1', service_date: '2026-08-01' };
    expect(unsubmitted([shiftA, shiftB], [ORPHAN])).toBe(0);
  });

  it('does not pair across a different caregiver, home or date', () => {
    const otherStaff = { ...SHIFT, id: 'sa-2', staff_id: 'st-2' };
    const otherHome = { ...SHIFT, id: 'sa-3', facility_id: 'fac-2' };
    const otherDate = { ...SHIFT, id: 'sa-4', service_date: '2026-08-02' };
    const pairs = pairTimecardsToShifts([otherStaff, otherHome, otherDate], [ORPHAN]);
    ['sa-2', 'sa-3', 'sa-4'].forEach((id) => expect(pairs.get(id).tc).toBeNull());
  });

  it('is display-only — it returns matches and never mutates the timecard', () => {
    const card = { ...ORPHAN };
    pairTimecardsToShifts([SHIFT], [card]);
    expect(card.schedule_assignment_id).toBeNull();
    expect(card).toEqual(ORPHAN);
  });

  it('tolerates empty / missing inputs', () => {
    expect(pairTimecardsToShifts([], []).size).toBe(0);
    expect(pairTimecardsToShifts(undefined, undefined).size).toBe(0);
    expect(pairTimecardsToShifts([SHIFT], [null]).get('sa-1').tc).toBeNull();
  });
});

describe('assignmentForTimecard — the reverse lookup', () => {
  const byId = { 'sa-1': SHIFT };
  const byKey = { [timecardKey('st-1', 'fac-1', '2026-08-01')]: SHIFT };

  it('prefers the explicit link over the triple', () => {
    const covered = { id: 'tc-x', staff_id: 'someone-else', facility_id: 'fac-9', work_date: '2026-08-01', schedule_assignment_id: 'sa-1' };
    expect(assignmentForTimecard(covered, { byId, byKey })).toBe(SHIFT);
  });

  it('falls back to the triple for an unlinked card', () => {
    expect(assignmentForTimecard(ORPHAN, { byId, byKey })).toBe(SHIFT);
  });

  it('returns null when nothing matches', () => {
    expect(assignmentForTimecard({ ...ORPHAN, work_date: '2026-09-09' }, { byId, byKey })).toBeNull();
    expect(assignmentForTimecard(null, { byId, byKey })).toBeNull();
  });
});

describe('unscheduled work is flagged, not blocked', () => {
  it('timecardHasNoShift is true only when the card names no shift AND none matches', () => {
    expect(timecardHasNoShift(ORPHAN, null)).toBe(true);
    expect(timecardHasNoShift(ORPHAN, SHIFT)).toBe(false);
    // A card that names its shift is never "no shift", even if this loader's
    // window did not fetch that assignment.
    expect(timecardHasNoShift({ ...ORPHAN, schedule_assignment_id: 'sa-1' }, null)).toBe(false);
  });

  it('computeAttention raises a noShift flag the reviewer can see', () => {
    const a = computeAttention(ORPHAN, null, { noShift: true });
    expect(a.noShift).toBe(true);
    expect(a.flags).toContain('no_shift');
  });

  it('computeAttention does not raise it by default', () => {
    const a = computeAttention(ORPHAN, null);
    expect(a.noShift).toBe(false);
    expect(a.flags).not.toContain('no_shift');
  });
});

describe('isDuplicateTimecardError', () => {
  it('recognises the (staff_id, facility_id, work_date) unique violation', () => {
    expect(isDuplicateTimecardError({ code: '23505' })).toBe(true);
    expect(isDuplicateTimecardError({ message: 'duplicate key value violates unique constraint "timecard_staff_id_facility_id_work_date_key"' })).toBe(true);
  });
  it('leaves every other failure alone', () => {
    expect(isDuplicateTimecardError({ code: '23503', message: 'foreign key violation' })).toBe(false);
    expect(isDuplicateTimecardError(null)).toBe(false);
  });
});

describe("rejected card from another caregiver", () => {
  it("leaves the shift owed by the caregiver on the board", async () => {
    const { pairTimecardsToShifts } = await import("../timesheetsData.js");
    const shifts = [{ id: "s1", staff_id: "B", facility_id: "F", service_date: "2026-12-09" }];
    const rejected = [{ id: "t1", staff_id: "A", facility_id: "F", work_date: "2026-12-09", schedule_assignment_id: "s1", status: "rejected" }];
    expect(pairTimecardsToShifts(shifts, rejected).get("s1").tc).toBeNull();
    const approved = [{ ...rejected[0], status: "approved" }];
    expect(pairTimecardsToShifts(shifts, approved).get("s1").tc.id).toBe("t1");
    const ownRejected = [{ ...rejected[0], staff_id: "B" }];
    expect(pairTimecardsToShifts(shifts, ownRejected).get("s1").tc.id).toBe("t1");
  });
});
