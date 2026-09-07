import { describe, it, expect } from 'vitest';
import {
  needsBankingDetails,
  normalizeGapRow,
  isPastCutoff,
  isValidLast4,
  buildSubmittedPayload,
  groupByCompany,
  achPairKey,
  describeWriteError,
} from '@/lib/achEnrollmentData';

// A row shaped exactly as check_ach_enrollment_gaps(true) returns it, after
// normalizeGapRow. staff_id / llc_id are the function's own columns — the only
// keys a write is ever addressed with.
const row = (over = {}) => ({
  staff_id: 'f80c75f9-6e42-4280-a120-90da4a75cbbd',
  llc_id: 'LLC-0002',
  llc_name: 'Abundant Peace',
  worker: 'Mereisi Tubetabua',
  contact_email: null,
  contact_phone: null,
  days: 4,
  exposure: 640,
  gap: 'pending',
  note: 'Submitted to the bank Sep 03 - awaiting approval',
  account_last4: '1187',
  payday: '2026-09-25',
  setup_by: '2026-09-22',
  days_left: 15,
  ...over,
});

describe('normalizeGapRow', () => {
  it('turns the numeric columns into numbers and keeps the ids and strings', () => {
    const r = normalizeGapRow({ ...row(), exposure: '1330', days: 7, days_left: '15' });
    expect(r).toMatchObject({
      staff_id: 'f80c75f9-6e42-4280-a120-90da4a75cbbd',
      llc_id: 'LLC-0002',
      exposure: 1330,
      days: 7,
      days_left: 15,
      note: 'Submitted to the bank Sep 03 - awaiting approval',
    });
  });

  it('is safe on junk', () => {
    expect(normalizeGapRow({ exposure: null, days: undefined, days_left: null }))
      .toMatchObject({ exposure: 0, days: 0, days_left: null });
  });
});

describe('needsBankingDetails', () => {
  it('is true only for the no-account-anywhere note', () => {
    expect(needsBankingDetails(row({ note: 'NO ACCOUNT ANYWHERE - chase banking details' }))).toBe(true);
    expect(needsBankingDetails(row({ note: 'has ...2001 elsewhere - just add the payee' }))).toBe(false);
    expect(needsBankingDetails(row({ note: '' }))).toBe(false);
    expect(needsBankingDetails({})).toBe(false);
  });
});

describe('isPastCutoff', () => {
  const today = '2026-09-07';
  it('is true when the function says no days are left', () => {
    expect(isPastCutoff(row({ days_left: 0, setup_by: '2026-09-22' }), today)).toBe(true);
    expect(isPastCutoff(row({ days_left: -3, setup_by: '2026-09-22' }), today)).toBe(true);
  });
  it('is true when setup_by is before today, whatever days_left says', () => {
    expect(isPastCutoff(row({ days_left: 15, setup_by: '2026-09-06' }), today)).toBe(true);
  });
  it('is false while the cutoff is today or later and days remain', () => {
    expect(isPastCutoff(row({ days_left: 15, setup_by: '2026-09-22' }), today)).toBe(false);
    expect(isPastCutoff(row({ days_left: 1, setup_by: '2026-09-07' }), today)).toBe(false);
  });
  it('does not flag a row with no cutoff at all', () => {
    expect(isPastCutoff(row({ days_left: null, setup_by: null }), today)).toBe(false);
  });
});

describe('isValidLast4', () => {
  it('accepts exactly four digits and nothing else', () => {
    expect(isValidLast4('1187')).toBe(true);
    expect(isValidLast4('0000')).toBe(true);
    expect(isValidLast4('118')).toBe(false);
    expect(isValidLast4('11875')).toBe(false);
    expect(isValidLast4('11a7')).toBe(false);
    expect(isValidLast4('')).toBe(false);
    expect(isValidLast4(null)).toBe(false);
  });
});

describe('buildSubmittedPayload', () => {
  const ids = { staff_id: 'staff-1', llc_id: 'LLC-0002' };
  const today = '2026-09-07';

  it('writes status pending and today as the submission date, keyed on the ids', () => {
    const r = buildSubmittedPayload(ids, today);
    expect(r).toEqual({
      ok: true,
      payload: { staff_id: 'staff-1', llc_id: 'LLC-0002', status: 'pending', submitted_on: '2026-09-07' },
    });
  });

  it('writes the optional banking details only when supplied', () => {
    const r = buildSubmittedPayload(
      { ...ids, bank_name: ' Wells Fargo ', account_last4: '1187', payee_name_at_bank: 'M Tubetabua' },
      today,
    );
    expect(r.ok).toBe(true);
    expect(r.payload).toMatchObject({
      bank_name: 'Wells Fargo',
      account_last4: '1187',
      payee_name_at_bank: 'M Tubetabua',
    });
  });

  it('never writes a blank field, so a re-submission cannot wipe what is on file', () => {
    const r = buildSubmittedPayload(
      { ...ids, bank_name: '   ', account_last4: '', payee_name_at_bank: undefined },
      today,
    );
    expect(r.ok).toBe(true);
    expect(Object.keys(r.payload).sort()).toEqual(['llc_id', 'staff_id', 'status', 'submitted_on']);
  });

  it('rejects a last-4 that is not exactly four digits', () => {
    expect(buildSubmittedPayload({ ...ids, account_last4: '118' }, today)).toEqual({
      ok: false,
      error: 'Account last 4 must be exactly four digits.',
    });
    expect(buildSubmittedPayload({ ...ids, account_last4: '11a7' }, today).ok).toBe(false);
  });

  it('refuses to build a write with no ids', () => {
    expect(buildSubmittedPayload({ staff_id: '', llc_id: 'LLC-0002' }, today).ok).toBe(false);
    expect(buildSubmittedPayload({ staff_id: 'staff-1', llc_id: null }, today).ok).toBe(false);
  });
});

describe('groupByCompany', () => {
  it('groups on llc_name, orders companies by TOTAL exposure and people by their own', () => {
    // B Co's one person (350) out-exposes either of A Co's individually, but
    // A Co is the bigger trip to the bank portal (400) and must come first.
    const grouped = groupByCompany([
      row({ llc_name: 'A Co', llc_id: 'LLC-1', worker: 'Small', exposure: 100 }),
      row({ llc_name: 'B Co', llc_id: 'LLC-2', worker: 'Big', exposure: 350 }),
      row({ llc_name: 'A Co', llc_id: 'LLC-1', worker: 'Medium', exposure: 300 }),
    ]);
    expect(grouped.map(g => g.llc_name)).toEqual(['A Co', 'B Co']);
    expect(grouped[0].exposure).toBe(400);
    expect(grouped[0].rows.map(r => r.worker)).toEqual(['Medium', 'Small']);
  });

  it('is empty for no rows', () => {
    expect(groupByCompany([])).toEqual([]);
  });
});

describe('achPairKey', () => {
  it('is stable for the same ids', () => {
    expect(achPairKey('s', 'LLC-1')).toBe(achPairKey('s', 'LLC-1'));
    expect(achPairKey('s', 'LLC-1')).not.toBe(achPairKey('s', 'LLC-2'));
  });
});

describe('describeWriteError', () => {
  it('surfaces the real database message, with details and hint when present', () => {
    expect(describeWriteError({ message: 'new row violates check constraint "x"', details: 'Failing row', hint: null }))
      .toBe('new row violates check constraint "x" — Failing row');
    expect(describeWriteError(new Error('Network down'))).toBe('Network down');
    expect(describeWriteError('plain')).toBe('plain');
    expect(describeWriteError(null)).toBe('Unknown error.');
  });
});
