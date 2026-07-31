import { describe, it, expect } from 'vitest';
import {
  ADJUSTMENT_TYPES, ADJUSTMENT_REASONS,
  validateDraft, signedAmount, composeDescription, reasonLabel, fmtAmount,
} from '@/lib/payrollAdjustments';

// The dialog always collects a POSITIVE amount; the sign comes from the type.
// Getting this backwards turns a deduction into a bonus, so it is pinned here.
describe('signedAmount', () => {
  it('stores a deduction negative', () => {
    expect(signedAmount('deduction', 26.96)).toBe(-26.96);
  });

  it('stores a bonus positive', () => {
    expect(signedAmount('addition', 100)).toBe(100);
  });

  it('ignores a typed minus sign — the type owns the sign', () => {
    expect(signedAmount('deduction', -26.96)).toBe(-26.96);
    expect(signedAmount('addition', -100)).toBe(100);
  });

  it('is 0 for junk rather than NaN', () => {
    expect(signedAmount('deduction', '')).toBe(-0);
    expect(signedAmount('addition', 'abc')).toBe(0);
  });
});

describe('validateDraft', () => {
  const ok = {
    adjustmentType: 'deduction', amount: '26.96',
    llcId: 'LLC-0001', reasonCode: 'lyft_uber', reasonOther: '',
  };

  it('accepts a complete draft', () => {
    expect(validateDraft(ok)).toEqual({});
  });

  it('requires an LLC — an unpinned adjustment can never be taken', () => {
    expect(validateDraft({ ...ok, llcId: '' }).llcId).toBeTruthy();
  });

  it('requires a reason', () => {
    expect(validateDraft({ ...ok, reasonCode: '' }).reasonCode).toBeTruthy();
  });

  it('requires free text when the reason is Other', () => {
    expect(validateDraft({ ...ok, reasonCode: 'other' }).reasonOther).toBeTruthy();
    expect(validateDraft({ ...ok, reasonCode: 'other', reasonOther: 'Parking' })).toEqual({});
  });

  it('rejects a non-positive amount', () => {
    expect(validateDraft({ ...ok, amount: '0' }).amount).toBeTruthy();
    expect(validateDraft({ ...ok, amount: '-5' }).amount).toBeTruthy();
    expect(validateDraft({ ...ok, amount: '' }).amount).toBeTruthy();
    expect(validateDraft({ ...ok, amount: 'abc' }).amount).toBeTruthy();
  });

  it('rejects sub-cent precision', () => {
    expect(validateDraft({ ...ok, amount: 26.961 }).amount).toBeTruthy();
    expect(validateDraft({ ...ok, amount: 26.96 })).toEqual({});
  });

  it('never returns a taxable_1099 field — it is not a human input', () => {
    expect(Object.keys(validateDraft({}))).not.toContain('taxable_1099');
  });
});

describe('composeDescription', () => {
  it('uses the reason label alone when there is no note', () => {
    expect(composeDescription({ reasonCode: 'tb_test' })).toBe('TB test fee');
  });

  it('appends the note after the reason', () => {
    expect(composeDescription({ reasonCode: 'tb_test', note: 'check #2213' }))
      .toBe('TB test fee — check #2213');
  });

  it('uses the free text as the head when the reason is Other', () => {
    expect(composeDescription({ reasonCode: 'other', reasonOther: 'Uniform', note: 'x' }))
      .toBe('Uniform — x');
  });

  it('drops a whitespace-only note', () => {
    expect(composeDescription({ reasonCode: 'equipment', note: '   ' })).toBe('Equipment');
  });
});

describe('option lists', () => {
  it('offers exactly Bonus and Deduction — reimbursement is not a UI choice', () => {
    expect(ADJUSTMENT_TYPES.map((t) => t.value)).toEqual(['addition', 'deduction']);
  });

  it('carries every reason the payroll team asked for', () => {
    expect(ADJUSTMENT_REASONS.map((r) => r.code)).toEqual([
      'lyft_uber', 'tb_test', 'health_screening', 'cpr_training',
      'equipment', 'overpayment_recovery', 'bonus', 'other',
    ]);
  });

  it('has no double-shift entry — that is a rate multiplier on the timecard', () => {
    const codes = ADJUSTMENT_REASONS.map((r) => r.code).join(' ');
    expect(codes).not.toMatch(/double/i);
  });

  it('labels a known code and passes an unknown one through', () => {
    expect(reasonLabel('cpr_training')).toBe('CPR training fee');
    expect(reasonLabel('made_up')).toBe('made_up');
  });
});

describe('fmtAmount', () => {
  it('renders a deduction with a leading minus, not parentheses', () => {
    expect(fmtAmount(-26.96)).toBe('-$26.96');
  });

  it('renders a bonus plainly and always to two decimals', () => {
    expect(fmtAmount(100)).toBe('$100.00');
    expect(fmtAmount(1234.5)).toBe('$1,234.50');
  });
});
