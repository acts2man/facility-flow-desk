import { describe, it, expect, vi } from 'vitest';

// computeAttention only reads/derives — it never touches the client — but the
// module imports the Supabase-backed client at load time, so stub it out.
vi.mock('@/api/base44Client', () => ({ base44: {} }));

import { computeAttention } from '@/lib/timesheetsData';

// Overnight shift 07:00 -> next-day 06:59, three assigned staggered breaks.
// Values mirror the shapes PostgREST returns (DB session tz = America/Los_Angeles):
// timestamptz with a -07:00 offset, break columns as bare `time` strings.
const OVERNIGHT = {
  scheduled_start: '2026-07-26T07:00:00-07:00',
  scheduled_end: '2026-07-27T06:59:00-07:00',
  shift_start: '2026-07-26T07:00:00-07:00',
  shift_end: '2026-07-27T06:59:00-07:00',
  break_1_start: '09:00:00', break_1_end: '10:00:00',
  break_2_start: '13:00:00', break_2_end: '14:00:00',
  break_3_start: '17:00:00', break_3_end: '18:00:00',
};
// A clean submission: clock = scheduled, breaks = assigned.
function clean(over = {}) {
  return {
    scheduled_start: OVERNIGHT.scheduled_start, scheduled_end: OVERNIGHT.scheduled_end,
    clock_in: OVERNIGHT.scheduled_start, clock_out: OVERNIGHT.scheduled_end,
    break1_out: '09:00:00', break1_in: '10:00:00',
    break2_out: '13:00:00', break2_in: '14:00:00',
    break3_out: '17:00:00', break3_in: '18:00:00',
    ...over,
  };
}
const asg = (over = {}) => ({ ...OVERNIGHT, ...over });

describe('computeAttention — time-mismatch detection (production cases)', () => {
  it('no flags when the submission matches the assignment exactly', () => {
    expect(computeAttention(clean(), asg())).toBeNull();
  });

  it('Manoa: a 29-minute break at the very end is BREAK IMPLAUSIBLE (red)', () => {
    // submitted break1 06:30-06:59 vs assigned 09:00-10:00
    const a = computeAttention(clean({ break1_out: '06:30:00', break1_in: '06:59:00' }), asg());
    expect(a.breakImplausible).toBe(true);
    expect(a.breakChanged).toBe(true);
    expect(a.flags).toContain('break_implausible');
  });

  it('Sakeasi: a break that crosses midnight is BREAK IMPLAUSIBLE (red)', () => {
    // submitted break1 11:30-00:00 (ends before it starts); break3 dropped
    const a = computeAttention(
      clean({ break1_out: '11:30:00', break1_in: '00:00:00', break3_out: null, break3_in: null }),
      asg({ break_1_start: '08:30:00', break_1_end: '09:30:00' }),
    );
    expect(a.breakImplausible).toBe(true);
    expect(a.flags[0]).toBe('break_implausible'); // red sorts first
  });

  it('Wahidi: a 90-minute wall-clock day on a 24h shift is HOURS SHORT (red), breaks do NOT flag', () => {
    // clock_in stamped a day early, clock_out 08:30 the next day -> wall span 90 min
    const a = computeAttention(
      clean({ clock_in: '2026-07-25T07:00:00-07:00', clock_out: '2026-07-27T08:30:00-07:00' }),
      asg(),
    );
    expect(a.hoursShort).toBe(true);
    expect(a.timesChanged).toBe(true);
    expect(a.breakChanged).toBe(false);      // his breaks match the assignment
    expect(a.breakImplausible).toBe(false);
    expect(a.submittedSpanMin).toBe(90);
    expect(a.schedSpanMin).toBe(1439);
  });

  it('an extra break not on the assignment is BREAK CHANGED (amber), not implausible', () => {
    // assignment has only two breaks; caregiver submits a plausible third
    const a = computeAttention(
      clean(),
      asg({ break_3_start: null, break_3_end: null }),
    );
    expect(a.breakChanged).toBe(true);
    expect(a.breakImplausible).toBe(false);
    expect(a.hoursShort).toBe(false);
  });

  it('changing a clock time (still most of the shift) is TIMES CHANGED (amber), not HOURS SHORT', () => {
    // clocked out at 05:00 instead of 06:59 -> ~22h wall span: changed, but well
    // over half the scheduled shift, so not "short".
    const a = computeAttention(clean({ clock_out: '2026-07-27T05:00:00-07:00' }), asg());
    expect(a.timesChanged).toBe(true);
    expect(a.hoursShort).toBe(false);
    expect(a.submittedSpanMin).toBe(1320); // 07:00 -> next-day 05:00
  });

  it('without an assignment, break-CHANGED is suppressed but implausibility still fires', () => {
    const changedOnly = computeAttention(clean(), null);
    expect(changedOnly).toBeNull(); // nothing intrinsically wrong, no assignment to differ from
    const stillBad = computeAttention(clean({ break1_out: '11:30:00', break1_in: '00:00:00' }), null);
    expect(stillBad.breakImplausible).toBe(true);
    expect(stillBad.breakChanged).toBe(false);
  });

  it('preserves the existing note-based flags', () => {
    const a = computeAttention(clean({ caregiver_note: 'left early, family emergency' }), asg());
    expect(a.note).toBe(true);
    expect(a.flags).toContain('note');
  });
});
