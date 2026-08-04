// Attendance Exceptions classification.
//
// The bug this file exists to prevent: the page used to read "shift ended + no
// ack + no timecard" as a NO-CALL NO-SHOW. On live data that produced 215
// no-call-no-shows in a single pay period against 2 recorded ones, 66 of them for
// caregivers who had explicitly confirmed the shift. "No-call no-show" is a
// disciplinary term; it must never be inferred from a missing document.
import { describe, it, expect, vi } from 'vitest';

// classifyRow is pure — it never touches the client — but the module imports the
// Supabase client at load time, so stub it out (repo convention).
vi.mock('@/lib/supabaseClient', () => ({ supabase: {} }));
vi.mock('@/lib/schedulingData', () => ({ getPeriodAssignments: async () => [] }));

import { classifyRow, CATEGORIES, CATEGORY_ORDER } from '@/lib/attendanceExceptionsData';

// Fixed clock; shifts below are placed either side of it.
const NOW = new Date('2026-08-04T12:00:00Z');
const ENDED = { shift_start: '2026-08-01T14:00:00Z', shift_end: '2026-08-02T13:59:00Z' };
const UNDERWAY = { shift_start: '2026-08-04T11:00:00Z', shift_end: '2026-08-05T10:59:00Z' };
const FUTURE = { shift_start: '2026-08-06T14:00:00Z', shift_end: '2026-08-07T13:59:00Z' };

const row = (over = {}) => ({ staff_id: 'staff-1', facility_id: 'fac-1', ...ENDED, ...over });
const classify = (r, hasTimecard = false) => classifyRow(r, { now: NOW, hasTimecard });

describe('NCNS is asserted only from a recorded no-show', () => {
  it('flags an office-recorded no-show', () => {
    expect(classify(row({ exception_type: 'no_call_no_show' }))).toBe('NCNS');
  });

  it('flags an office-recorded no-show even when a timecard exists', () => {
    // The office deliberately recorded this; a stray timecard does not erase it.
    expect(classify(row({ exception_type: 'no_call_no_show' }), true)).toBe('NCNS');
  });

  it('honours a no-show ack if that value is ever added to the CHECK constraint', () => {
    expect(classify(row({ ack_status: 'no_call_no_show' }))).toBe('NCNS');
  });

  // ── The regression itself ────────────────────────────────────────────────
  it('does NOT call a silent ended shift with no timecard a no-show', () => {
    expect(classify(row({ ack_status: null }))).toBe('NO_TIMESHEET');
  });

  it('does NOT call a CONFIRMED ended shift with no timecard a no-show', () => {
    // 66 of the 215 false positives looked exactly like this: the caregiver said
    // they were coming, worked, and simply had not filed the timesheet.
    expect(classify(row({ ack_status: 'confirmed' }))).toBe('NO_TIMESHEET');
  });

  it('never returns NCNS for any combination lacking a recorded no-show', () => {
    const acks = [null, 'confirmed', 'late', 'absent'];
    const shifts = [ENDED, UNDERWAY, FUTURE];
    for (const ack_status of acks) {
      for (const shift of shifts) {
        for (const hasTimecard of [true, false]) {
          const got = classify(row({ ack_status, ...shift }), hasTimecard);
          expect(got, `ack=${ack_status} start=${shift.shift_start} tc=${hasTimecard}`).not.toBe('NCNS');
        }
      }
    }
  });
});

describe('recorded acks keep their own categories', () => {
  it('late', () => expect(classify(row({ ack_status: 'late' }))).toBe('LATE'));
  it('absent', () => expect(classify(row({ ack_status: 'absent' }))).toBe('ABSENT'));

  it('an absent ack stays ABSENT and is not folded into the no-show count', () => {
    // Someone who reported an absence did make contact — that is the opposite of
    // a "no-CALL no-show".
    expect(classify(row({ ack_status: 'absent' }))).not.toBe('NCNS');
  });
});

describe('NO_TIMESHEET is a paperwork gap', () => {
  it('fires when the shift ended and no timesheet was filed', () => {
    expect(classify(row())).toBe('NO_TIMESHEET');
  });

  it('clears as soon as the timesheet exists', () => {
    expect(classify(row(), true)).toBe(null);
  });

  it('does not fire before the shift has ended', () => {
    expect(classify(row(UNDERWAY))).toBe('NO_RESPONSE');
    expect(classify(row(FUTURE))).toBe(null);
  });

  it('does not fire for an unassigned cell (nobody to owe a timesheet)', () => {
    expect(classify(row({ staff_id: null }))).toBe(null);
  });

  it('carries no disciplinary weight and is not an attendance claim', () => {
    expect(CATEGORIES.NO_TIMESHEET.weight).toBe(0);
    expect(CATEGORIES.NO_TIMESHEET.attendance).toBe(false);
    expect(CATEGORIES.NCNS.attendance).toBe(true);
  });

  it('is labelled without implying absence', () => {
    expect(CATEGORIES.NO_TIMESHEET.label).toMatch(/timesheet/i);
    expect(CATEGORIES.NO_TIMESHEET.label).not.toMatch(/no.?show|absent|miss/i);
  });
});

describe('NO_RESPONSE states only that no ack is on file', () => {
  it('fires while the shift is underway and silent', () => {
    expect(classify(row(UNDERWAY))).toBe('NO_RESPONSE');
  });

  it('does not fire once an ack exists', () => {
    expect(classify(row({ ack_status: 'confirmed', ...UNDERWAY }))).toBe(null);
  });

  it('carries no attendance claim', () => {
    expect(CATEGORIES.NO_RESPONSE.attendance).toBe(false);
  });
});

describe('category table integrity', () => {
  it('every ordered key resolves to a definition', () => {
    CATEGORY_ORDER.forEach((k) => expect(CATEGORIES[k]?.key).toBe(k));
  });

  it('every category classifyRow can return is in CATEGORY_ORDER', () => {
    // Guards the page's counters, which are seeded from CATEGORY_ORDER.
    const produced = new Set();
    for (const ack_status of [null, 'confirmed', 'late', 'absent']) {
      for (const exception_type of [null, 'no_call_no_show']) {
        for (const shift of [ENDED, UNDERWAY, FUTURE]) {
          for (const hasTimecard of [true, false]) {
            const got = classify(row({ ack_status, exception_type, ...shift }), hasTimecard);
            if (got) produced.add(got);
          }
        }
      }
    }
    produced.forEach((k) => expect(CATEGORY_ORDER).toContain(k));
  });

  it('only recorded-attendance categories carry weight', () => {
    CATEGORY_ORDER.forEach((k) => {
      if (!CATEGORIES[k].attendance) expect(CATEGORIES[k].weight).toBeLessThanOrEqual(1);
    });
  });
});
