import { describe, it, expect } from 'vitest';
import {
  needsBankingDetails,
  normalizeGapRow,
  isPastCutoff,
  isValidLast4,
  buildSubmittedPayload,
  buildApprovedPayload,
  buildPayeeNamePayload,
  normalizePayeeName,
  groupByCompany,
  achPairKey,
  describeWriteError,
  describeLast4Change,
  ACH_BANK_DETAIL_ROLES,
} from '@/lib/achEnrollmentData';
import { canAccessPayroll, canViewPayRates } from '@/lib/permissions';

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
      last4: null,
      bank: null,
    });
  });

  it('hands the last 4 and bank name to the audited savers, not the upsert', () => {
    const r = buildSubmittedPayload(
      { ...ids, bank_name: ' Wells Fargo ', account_last4: '1187', payee_name_at_bank: 'M Tubetabua' },
      today,
    );
    expect(r.ok).toBe(true);
    expect(r.payload).toMatchObject({ payee_name_at_bank: 'M Tubetabua' });
    expect(r.payload).not.toHaveProperty('bank_name');
    expect(r.payload).not.toHaveProperty('account_last4');
    expect(r.last4).toBe('1187');
    expect(r.bank).toBe('Wells Fargo');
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

describe('normalizePayeeName', () => {
  it('trims and otherwise leaves the name exactly as typed — a transposition is the point', () => {
    expect(normalizePayeeName('  Peti, Ateilaite ')).toBe('Peti, Ateilaite');
    expect(normalizePayeeName('NAKAUCIRI, RUPENI')).toBe('NAKAUCIRI, RUPENI');
  });
  it('is null for nothing', () => {
    expect(normalizePayeeName('')).toBeNull();
    expect(normalizePayeeName('   ')).toBeNull();
    expect(normalizePayeeName(null)).toBeNull();
    expect(normalizePayeeName(undefined)).toBeNull();
  });
});

describe('buildApprovedPayload', () => {
  const ids = { staff_id: 'f80c75f9-6e42-4280-a120-90da4a75cbbd', llc_id: 'LLC-0002' };
  const today = '2026-09-10';

  it('writes status active and today as the approval date, keyed on the ids', () => {
    expect(buildApprovedPayload(ids, today)).toEqual({
      ok: true,
      payload: { ...ids, status: 'active', approved_on: today },
    });
  });
  it('writes the payee name as the bank shows it when supplied', () => {
    const r = buildApprovedPayload({ ...ids, payee_name_at_bank: ' Peti, Ateilaite ' }, today);
    expect(r.ok).toBe(true);
    expect(r.payload.payee_name_at_bank).toBe('Peti, Ateilaite');
  });
  it('never writes a blank name, so approving cannot wipe one captured at submission', () => {
    const r = buildApprovedPayload({ ...ids, payee_name_at_bank: '   ' }, today);
    expect(r.ok).toBe(true);
    expect(r.payload).not.toHaveProperty('payee_name_at_bank');
  });
  it('refuses to build a write with no ids', () => {
    expect(buildApprovedPayload({ staff_id: ids.staff_id }, today).ok).toBe(false);
    expect(buildApprovedPayload({ llc_id: ids.llc_id }, today).ok).toBe(false);
  });
});

describe('buildPayeeNamePayload', () => {
  const ids = { staff_id: 'f80c75f9-6e42-4280-a120-90da4a75cbbd', llc_id: 'LLC-0002' };

  it('is an update addressed by the ids, carrying ONLY the payee name', () => {
    expect(buildPayeeNamePayload({ ...ids, payee_name_at_bank: 'Peti, Ateilaite' })).toEqual({
      ok: true,
      match: ids,
      payload: { payee_name_at_bank: 'Peti, Ateilaite' },
    });
  });
  it('a blank clears the name to null — the profile lets an operator undo a wrong entry', () => {
    expect(buildPayeeNamePayload({ ...ids, payee_name_at_bank: '' }).payload).toEqual({ payee_name_at_bank: null });
  });
  it('never touches status or dates', () => {
    const r = buildPayeeNamePayload({ ...ids, payee_name_at_bank: 'x', status: 'active', approved_on: '2026-09-10' });
    expect(Object.keys(r.payload)).toEqual(['payee_name_at_bank']);
  });
  it('refuses to build a write with no ids', () => {
    expect(buildPayeeNamePayload({ staff_id: ids.staff_id, payee_name_at_bank: 'x' }).ok).toBe(false);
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

// ── Account last 4 / bank name (migration 20261216041000) ────────────────────

describe('ACH_BANK_DETAIL_ROLES', () => {
  // The database gate is can_edit_ach_bank_details() = can_manage_ach_enrollment()
  // (the table's own RLS gate): an active platform admin, or can_run_payout() on an
  // active login. The card only mounts behind canAccessPayroll, so these three.
  // The card is already gated by canAccessPayroll, so this list is documentation
  // — this test is what stops it becoming documentation of something untrue.
  it('is exactly the roles canViewPayRates / canAccessPayroll allow', () => {
    const everyRole = [
      'app_manager', 'executive_director', 'office_manager', 'accounting_manager',
      'resident_services_coordinator', 'placement_agent', 'home_director',
      'compliance_manager', 'home_admin', 'care_home_admin', 'care_home_staff',
      'caregiver', 'it_department', 'staff', null, undefined, '',
    ];
    const allowedByCode = everyRole.filter((r) => canAccessPayroll(r));
    expect([...ACH_BANK_DETAIL_ROLES].sort()).toEqual([...allowedByCode].sort());
    expect([...ACH_BANK_DETAIL_ROLES].sort())
      .toEqual(['app_manager', 'executive_director', 'office_manager']);
    // canViewPayRates is the same concept; the card and the RPC must agree with both.
    expect(everyRole.filter((r) => canViewPayRates(r)).sort()).toEqual([...allowedByCode].sort());
  });
});

describe('describeLast4Change', () => {
  const enrol = (llc, last4) => ({ llc_id: llc, account_last4: last4 });

  it('names the old value, the new one and the number of companies', () => {
    const plan = describeLast4Change({
      rows: [enrol('LLC-0001', '1111'), enrol('LLC-0002', '1111'), enrol('LLC-0003', '1111')],
      newLast4: '4321',
      workerName: 'Mereisi Tubetabua',
    });
    expect(plan.ok).toBe(true);
    expect(plan.message).toBe(
      'This will change the account ending in 1111 to 4321 at all 3 companies for Mereisi Tubetabua.',
    );
    expect(plan.companyCount).toBe(3);
    expect(plan.changingCount).toBe(3);
    expect(plan.detail).toBeNull();
  });

  it('says "company" in the singular for a worker at one company', () => {
    const plan = describeLast4Change({ rows: [enrol('LLC-0001', '1111')], newLast4: '4321', workerName: 'Ana' });
    expect(plan.message).toBe('This will change the account ending in 1111 to 4321 at the 1 company for Ana.');
  });

  // 8 of 75 workers on live already hold different last 4s across their
  // companies, so a single "ending in X" would be a false statement.
  it('lists every value on file when the records do not agree, and says so', () => {
    const plan = describeLast4Change({
      rows: [enrol('LLC-0001', '2222'), enrol('LLC-0002', '1111'), enrol('LLC-0003', '1111')],
      newLast4: '4321',
      workerName: 'Ana',
    });
    expect(plan.message).toBe(
      'This will change the account ending in 1111 or 2222 to 4321 at all 3 companies for Ana.',
    );
    expect(plan.currentValues).toEqual(['1111', '2222']);
    expect(plan.detail).toContain('do not currently agree');
    expect(plan.detail).toContain('2 different account numbers');
  });

  it('says "set", not "change", when no record carries a number yet', () => {
    const plan = describeLast4Change({
      rows: [enrol('LLC-0001', null), enrol('LLC-0002', '')],
      newLast4: '4321',
      workerName: 'Ana',
    });
    expect(plan.message).toBe('This will set the account ending in 4321 at all 2 companies for Ana.');
    expect(plan.currentValues).toEqual([]);
    expect(plan.detail).toBeNull();
  });

  it('calls out the blank records that will be filled in alongside', () => {
    const plan = describeLast4Change({
      rows: [enrol('LLC-0001', '1111'), enrol('LLC-0002', null), enrol('LLC-0003', null)],
      newLast4: '4321',
      workerName: 'Ana',
    });
    expect(plan.detail).toBe('2 of the 3 records have no account number yet. Saving fills them in too.');
  });

  it('reads correctly when exactly one record is blank', () => {
    const plan = describeLast4Change({
      rows: [enrol('LLC-0001', '1111'), enrol('LLC-0002', '1111'), enrol('LLC-0003', null)],
      newLast4: '4321',
      workerName: 'Ana',
    });
    expect(plan.detail).toBe('1 of the 3 records has no account number yet. Saving fills it in too.');
  });

  it('counts only the records that actually move', () => {
    const plan = describeLast4Change({
      rows: [enrol('LLC-0001', '4321'), enrol('LLC-0002', '1111')],
      newLast4: '4321',
    });
    expect(plan.changingCount).toBe(1);
    expect(plan.companyCount).toBe(2);
    expect(plan.message).toBe('This will change the account ending in 1111 to 4321 at 1 of the 2 companies for this worker.');
  });

  it('says nothing changes when every company already reads the number', () => {
    const plan = describeLast4Change({ rows: [enrol('LLC-0001', '4321')], newLast4: '4321', workerName: 'Ana' });
    expect(plan.ok).toBe(true);
    expect(plan.changingCount).toBe(0);
    expect(plan.message).toBe('Every company already reads 4321 for Ana.');
  });

  it('falls back to "this worker" with no name', () => {
    const plan = describeLast4Change({ rows: [enrol('LLC-0001', '1111')], newLast4: '4321' });
    expect(plan.message).toContain('for this worker.');
  });

  it('refuses anything that is not exactly four digits — the same rule as the RPC', () => {
    for (const bad of ['', ' ', '123', '12345', 'abcd', '12a4', null, undefined]) {
      const plan = describeLast4Change({ rows: [enrol('LLC-0001', '1111')], newLast4: bad });
      expect(plan.ok).toBe(false);
      expect(plan.error).toBe('The account last 4 must be exactly four digits.');
    }
  });

  it('refuses a worker with no enrollment at all, as the RPC does (P0002)', () => {
    const plan = describeLast4Change({ rows: [], newLast4: '4321', workerName: 'Ana' });
    expect(plan.ok).toBe(false);
    expect(plan.error).toContain('not set up as an ACH payee at any company');
    expect(plan.companyCount).toBe(0);
  });

  it('is safe on junk input', () => {
    const plan = describeLast4Change();
    expect(plan.ok).toBe(false);
    expect(plan.companyCount).toBe(0);
    expect(plan.currentValues).toEqual([]);
  });
});
