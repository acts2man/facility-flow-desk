// ============================================================================
// Gas / Transportation — the preset that stops fuel money being taken OFF a
// caregiver's check.
//
// The incident this guards: a caregiver drove a resident to an appointment in
// his own car, Mark approved $50 for gas, and the office recorded it as a
// DEDUCTION of -$50 — "he took a clients appointment in his personal car was
// approved by Mark for $50 gas money". That would have removed $50 from his
// check instead of adding $50 to it, a $100 swing against him. It was caught in
// the database before payout.
//
// Two claims under test, and they are separate:
//   1. The preset writes the RIGHT ROW — type 'reimbursement', amount POSITIVE,
//      no taxable_1099 key (the database trigger owns that column), note required.
//   2. The DIRECTION of every mode is stated before save, so the wrong one is
//      visible on the form rather than in the ledger afterwards.
//
// And the constraint that must survive both: the people who record these — Home
// Directors and Team Leads — still may not see a pay rate anywhere.
// ============================================================================
import { describe, it, expect, vi, beforeEach } from 'vitest';

const created = [];
vi.mock('@/api/base44Client', () => ({
  base44: {
    entities: {
      StaffPayrollAdjustment: {
        create: (row) => { created.push(row); return Promise.resolve({ id: 'adj-1', ...row }); },
      },
    },
  },
}));
vi.mock('@/lib/supabaseClient', () => ({ supabase: { rpc: vi.fn() } }));

import {
  ADJUSTMENT_MODES,
  ADJUSTMENT_REASONS,
  GAS_REASON,
  GAS_SUGGESTED_AMOUNTS,
  createAdjustment,
  modeByKey,
  modeForReason,
  previewLine,
  reasonRequiresNote,
} from '@/lib/payrollAdjustments';
import { canCreatePayrollAdjustment, canViewPayRates } from '@/lib/permissions';

const PERIOD = { period_start: '2026-09-01', period_end: '2026-09-15' };

const gasArgs = (over = {}) => ({
  staffId: 'staff-1',
  llcId: 'LLC-0003',
  type: 'reimbursement',
  amount: 50,
  reason: GAS_REASON,
  note: 'Drove Mr. R to his cardiology appointment 8/14, approved by Mark.',
  period: PERIOD,
  approvedBy: 'Mark',
  ...over,
});

beforeEach(() => { created.length = 0; });

describe('the preset is a REASON, not a new adjustment_type', () => {
  it('sits in the reason list and carries the reimbursement type', () => {
    const gas = ADJUSTMENT_REASONS.find(r => r.value === GAS_REASON);
    expect(gas).toBeTruthy();
    expect(gas.label).toBe('Gas / Transportation');
    expect(gas.type).toBe('reimbursement');
  });

  // A fifth type would mean extending spa_derive_taxable_1099 and its CHECK
  // constraint — i.e. touching the tax treatment of every existing row.
  it('adds no adjustment_type beyond the three the database already derives', () => {
    const types = new Set(ADJUSTMENT_MODES.map(m => m.type));
    expect([...types].sort()).toEqual(['addition', 'deduction', 'reimbursement']);
  });

  it('selecting it from any dollar mode lands on Reimbursement, never Bonus', () => {
    // Bonus would have been the right DIRECTION and the wrong tax treatment:
    // an addition is taxable_1099 = true, and repaid fuel is not income.
    expect(modeForReason(GAS_REASON)).toBe('reimbursement');
    expect(modeByKey(modeForReason(GAS_REASON)).type).toBe('reimbursement');
  });

  it('leaves the existing reason mappings alone', () => {
    expect(modeForReason('lyft_uber_ride')).toBe('deduction');
    expect(modeForReason('bonus')).toBe('bonus');
    expect(modeForReason('other')).toBe(null);
  });
});

describe('createAdjustment — what actually reaches the table', () => {
  it('writes a POSITIVE amount under adjustment_type reimbursement', async () => {
    await createAdjustment(gasArgs());
    expect(created).toHaveLength(1);
    expect(created[0].adjustment_type).toBe('reimbursement');
    expect(created[0].amount).toBe(50);
    expect(created[0].amount).toBeGreaterThan(0);
  });

  // The column is derived by trigger and CHECK-enforced. A client that sends it
  // is one schema change away from writing the wrong tax treatment.
  it('never sends taxable_1099', async () => {
    await createAdjustment(gasArgs());
    expect('taxable_1099' in created[0]).toBe(false);
  });

  it('keeps the trip and the approver on the description', async () => {
    await createAdjustment(gasArgs());
    expect(created[0].description).toBe(
      'Gas / Transportation — Drove Mr. R to his cardiology appointment 8/14, approved by Mark.',
    );
    expect(created[0].approved_by).toBe('Mark');
  });

  it('varies with the amount typed — nothing is hardcoded to $50 or $65', async () => {
    await createAdjustment(gasArgs({ amount: 37.42 }));
    expect(created[0].amount).toBe(37.42);
  });

  it('refuses a gas entry with no note', async () => {
    await expect(createAdjustment(gasArgs({ note: '   ' }))).rejects.toThrow(/trip|approved/i);
    expect(created).toHaveLength(0);
  });

  // The incident, reproduced and refused: even if the form is bypassed, the
  // write will not turn gas money into a deduction.
  it('refuses gas money filed as a deduction', async () => {
    await expect(createAdjustment(gasArgs({ type: 'deduction' }))).rejects.toThrow(/Reimbursement/i);
    expect(created).toHaveLength(0);
  });

  it('still stores a real deduction NEGATIVE', async () => {
    await createAdjustment({
      ...gasArgs(), type: 'deduction', reason: 'lyft_uber_ride', note: 'ride on 7/12',
    });
    expect(created[0].adjustment_type).toBe('deduction');
    expect(created[0].amount).toBe(-50);
  });

  it('still stores a plain reimbursement and a bonus POSITIVE', async () => {
    await createAdjustment({ ...gasArgs(), reason: 'equipment', note: '' });
    await createAdjustment({ ...gasArgs(), type: 'addition', reason: 'bonus', note: '' });
    expect(created.map(r => r.amount)).toEqual([50, 50]);
  });

  it('suggests amounts as a hint only — the field is free text', () => {
    // The list may inform a prefill button; it must never be the set of legal
    // values, because the figure follows the trip.
    expect(GAS_SUGGESTED_AMOUNTS).toEqual([50, 65]);
  });
});

describe('reasonRequiresNote', () => {
  it('covers Other and Gas / Transportation, and nothing else', () => {
    const required = ADJUSTMENT_REASONS.filter(r => reasonRequiresNote(r.value)).map(r => r.value);
    expect(required.sort()).toEqual([GAS_REASON, 'other'].sort());
  });
});

describe('previewLine — the direction, in words, before save', () => {
  const name = 'Isikeli Tuikenatabua';

  it('says LESS for a deduction', () => {
    expect(previewLine({ name, mode: 'deduction', amount: 50 }))
      .toBe('Isikeli Tuikenatabua will receive $50.00 less on this check.');
  });

  it('says MORE for a reimbursement — the gas case', () => {
    expect(previewLine({ name, mode: 'reimbursement', amount: 50 }))
      .toBe('Isikeli Tuikenatabua will receive $50.00 more on this check.');
  });

  it('says MORE for a dollar bonus', () => {
    expect(previewLine({ name, mode: 'bonus', amount: 65 }))
      .toBe('Isikeli Tuikenatabua will receive $65.00 more on this check.');
  });

  // The day path must stay dollar-free: a returned amount divided by the days
  // just typed IS the rate, and these seats may not see one.
  it('says MORE in DAYS for an extra-days payout, with no dollar figure', () => {
    const line = previewLine({ name, mode: 'extra_days', days: 2 });
    expect(line).toBe('Isikeli Tuikenatabua will receive 2 days at their daily rate more on this check.');
    expect(line).not.toMatch(/\$/);
  });

  it('says nothing until there is a real figure', () => {
    expect(previewLine({ name, mode: 'reimbursement', amount: '' })).toBe(null);
    expect(previewLine({ name, mode: 'reimbursement', amount: 0 })).toBe(null);
    expect(previewLine({ name, mode: 'deduction', amount: 'abc' })).toBe(null);
    expect(previewLine({ name, mode: 'extra_days', days: '' })).toBe(null);
  });

  it('falls back to a neutral subject rather than an empty sentence', () => {
    expect(previewLine({ name: '', mode: 'deduction', amount: 10 }))
      .toBe('This caregiver will receive $10.00 less on this check.');
  });

  it('every mode declares a direction, and only Deduction takes money away', () => {
    for (const m of ADJUSTMENT_MODES) {
      expect(['more', 'less']).toContain(m.direction);
      expect(m.directionText).toBeTruthy();
      expect(m.direction).toBe(m.key === 'deduction' ? 'less' : 'more');
    }
  });

  // The direction words are what the buttons render. If a mode's wording ever
  // stops matching its direction, the form starts lying about the money.
  it('states the direction in plain words on every option', () => {
    const text = Object.fromEntries(ADJUSTMENT_MODES.map(m => [m.key, m.directionText]));
    expect(text.deduction).toMatch(/OFF their check/);
    expect(text.reimbursement).toMatch(/ADDS money to their check/);
    expect(text.bonus).toMatch(/ADDS money/);
    expect(text.bonus).toMatch(/1099/);
    expect(text.extra_days).toMatch(/ADDS days/);
    expect(text.extra_days).toMatch(/1099/);
  });
});

describe('the seats who record these still cannot see pay', () => {
  // Pio (Home Director) and Una (Team Lead / compliance_manager) are usually the
  // ones who know the trip happened. PR #609 gave them the adjustment; this
  // preset must not have handed them a rate along with it.
  it('lets Home Director and Team Lead record one, with no pay-rate access', () => {
    for (const role of ['home_director', 'compliance_manager']) {
      expect(canCreatePayrollAdjustment(role)).toBe(true);
      expect(canViewPayRates(role)).toBe(false);
    }
  });
});
