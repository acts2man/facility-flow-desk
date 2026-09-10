import { describe, it, expect, vi, beforeEach } from 'vitest';

// public.timecard: clock_in / clock_out are timestamptz, but break1_out …
// break3_in and expected_arrival are `time without time zone`. The office
// "Enter timecard" modal used to route every input through anchorWall, which
// produced "2026-08-28T19:00:00.000Z" for the break columns and Postgres
// rejected the insert with `invalid input syntax for type time`. These tests
// pin the payload shape: timestamps for the clocks, bare "HH:MM:SS" (or null)
// for the breaks.
const mock = { create: vi.fn() };
vi.mock('@/api/base44Client', () => ({
  base44: { entities: { Timecard: { create: (...a) => mock.create(...a) } } },
}));

import { toTimeOnly, createManualTimecard } from '@/lib/timesheetsData';

const ISO_TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const TIME_ONLY = /^\d{2}:\d{2}:\d{2}$/;

describe('toTimeOnly', () => {
  it('formats the 24h "HH:MM" an <input type="time"> produces', () => {
    expect(toTimeOnly('11:00')).toBe('11:00:00');
    expect(toTimeOnly('19:05')).toBe('19:05:00');
    expect(toTimeOnly('00:30')).toBe('00:30:00');
    expect(toTimeOnly('7:00')).toBe('07:00:00');
  });
  it('accepts a 12-hour "07:00 AM" style input', () => {
    expect(toTimeOnly('07:00 AM')).toBe('07:00:00');
    expect(toTimeOnly('7:00 PM')).toBe('19:00:00');
    expect(toTimeOnly('12:00 AM')).toBe('00:00:00');
    expect(toTimeOnly('12:15 PM')).toBe('12:15:00');
    expect(toTimeOnly('6:59am')).toBe('06:59:00');
  });
  it('passes through a stored Postgres time value unchanged', () => {
    expect(toTimeOnly('11:00:00')).toBe('11:00:00');
    expect(toTimeOnly('14:30:15.5')).toBe('14:30:15');
  });
  it('returns null (never "" and never a timestamp) for blank or bad input', () => {
    expect(toTimeOnly('')).toBeNull();
    expect(toTimeOnly('   ')).toBeNull();
    expect(toTimeOnly(null)).toBeNull();
    expect(toTimeOnly(undefined)).toBeNull();
    expect(toTimeOnly('2026-08-28T19:00:00.000Z')).toBeNull();
    expect(toTimeOnly('25:00')).toBeNull();
    expect(toTimeOnly('13:00 PM')).toBeNull();
    expect(toTimeOnly('abc')).toBeNull();
  });
});

describe('createManualTimecard payload column types', () => {
  const row = {
    workDate: '2026-08-28',
    staffId: 'staff-1',
    facilityId: 'fac-1',
    assignmentId: 'asg-1',
    llcName: 'Golden Heritage LLC',
    scheduledStart: '2026-08-28T14:00:00.000Z', // 07:00 PT (PDT)
    scheduledEnd: '2026-08-29T13:59:00.000Z',   // 06:59 PT next day
  };
  const user = { id: 'user-1' };

  beforeEach(() => { mock.create.mockReset(); mock.create.mockResolvedValue({ id: 'tc-1' }); });

  it('sends breaks as bare HH:MM:SS strings and clocks as timestamps', async () => {
    await createManualTimecard({
      row, reasonCode: 'on_leave', reasonNote: '',
      times: { clock_in: '07:00', clock_out: '06:59' },
      breaks: [{ out: '11:00', in: '12:00' }, { out: '14:00', in: '15:00' }, { out: '18:00', in: '19:00' }],
      user,
    });
    expect(mock.create).toHaveBeenCalledTimes(1);
    const p = mock.create.mock.calls[0][0];
    expect(p.break1_out).toBe('11:00:00');
    expect(p.break1_in).toBe('12:00:00');
    expect(p.break2_out).toBe('14:00:00');
    expect(p.break2_in).toBe('15:00:00');
    expect(p.break3_out).toBe('18:00:00');
    expect(p.break3_in).toBe('19:00:00');
    ['break1_out', 'break1_in', 'break2_out', 'break2_in', 'break3_out', 'break3_in'].forEach(c => {
      expect(p[c]).toMatch(TIME_ONLY);
      expect(p[c]).not.toMatch(ISO_TS);
    });
    // clock_in / clock_out are timestamptz and keep the anchorWall handling.
    expect(p.clock_in).toBe('2026-08-28T14:00:00.000Z');
    expect(p.clock_out).toBe('2026-08-29T13:59:00.000Z'); // overnight: next calendar day
    expect(p.clock_in).toMatch(ISO_TS);
    expect(p.clock_out).toMatch(ISO_TS);
    expect(p.admin_entry_reason).toBe('on_leave');
    expect(p.entry_source).toBe('admin_manual');
  });

  it('sends empty or half-filled breaks as null, not "" and not a timestamp', async () => {
    await createManualTimecard({
      row, reasonCode: 'other', reasonNote: 'phone submission',
      times: { clock_in: '07:00', clock_out: '15:00' },
      breaks: [{ out: '', in: '' }, { out: '14:00', in: '' }],
      user,
    });
    const p = mock.create.mock.calls[0][0];
    ['break1_out', 'break1_in', 'break2_out', 'break2_in', 'break3_out', 'break3_in'].forEach(c => {
      expect(p).toHaveProperty(c);
      expect(p[c]).toBeNull();
    });
    expect(p.clock_out).toBe('2026-08-28T22:00:00.000Z'); // same day: 15:00 PT is after 07:00 start
    expect(p.admin_entry_reason).toBe('other: phone submission');
  });
});
