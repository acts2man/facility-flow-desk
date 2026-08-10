// Fee rules for the hosted checkout page (/pay/<token>).
//
// The module under test lives with the edge functions
// (supabase/functions/_shared/paymentFees.ts) because that is where it runs —
// pay-portal's `prepare` and `pay` both call it. It is imported here rather than
// duplicated: a second copy of these rules in src/ is exactly the drift this
// test exists to prevent. (Precedent: certificationText.test.js reads the
// timesheet-portal edge function directly.)
//
// These are compliance rules, not preferences. The surcharge cap and the
// credit-only allow-list are the two assertions that must never be relaxed to
// make a change pass.

import { describe, it, expect } from 'vitest';
import {
  computeFee,
  FEE_LABELS,
  ACH_FEE_CAP_CENTS,
} from '../../../supabase/functions/_shared/paymentFees.ts';

describe('card surcharge', () => {
  it('applies 2.9% + $0.30 to a credit card when that is under the 3% cap', () => {
    // $500.00 care → 2.9% = $14.50, + $0.30 = $14.80. Cap (3%) = $15.00.
    const fee = computeFee(50_000, 'card', 'credit');
    expect(fee.fee_cents).toBe(1480);
    expect(fee.fee_kind).toBe('card_surcharge');
    expect(fee.total_cents).toBe(51_480);
  });

  it('hard-caps the surcharge at 3% of the care amount', () => {
    // $10.00 care → 2.9% + $0.30 = $0.59, which is 5.9% — over the ceiling.
    // The cap is what keeps small payments compliant, so it must bind here.
    const fee = computeFee(1_000, 'card', 'credit');
    expect(fee.fee_cents).toBe(30); // 3% of $10.00
    expect(fee.fee_cents).toBeLessThanOrEqual(Math.round(1_000 * 0.03));
  });

  it('never exceeds 3% at any amount', () => {
    for (const care of [100, 137, 999, 1_000, 5_000, 12_345, 100_000, 987_654]) {
      const fee = computeFee(care, 'card', 'credit');
      expect(fee.fee_cents).toBeLessThanOrEqual(Math.round(care * 0.03));
    }
  });

  it('labels the card fee a surcharge', () => {
    expect(computeFee(50_000, 'card', 'credit').fee_label).toBe(FEE_LABELS.card_surcharge);
  });
});

describe('the funding allow-list — fee ONLY when funding is credit', () => {
  // Surcharging a US debit or prepaid card is prohibited, and 'unknown' is the
  // case where we cannot prove otherwise. Every one of these must be $0.
  it.each([['debit'], ['prepaid'], ['unknown'], [''], [null], [undefined], ['CREDIT'], ['credit_card']])(
    'charges no fee for card funding %p',
    (funding) => {
      const fee = computeFee(50_000, 'card', funding);
      expect(fee.fee_cents).toBe(0);
      expect(fee.fee_kind).toBe('none');
      expect(fee.total_cents).toBe(50_000);
    },
  );

  it('charges no fee for an unrecognised method type', () => {
    expect(computeFee(50_000, 'link', null).fee_cents).toBe(0);
    expect(computeFee(50_000, null, null).fee_cents).toBe(0);
  });
});

describe('ACH processing fee', () => {
  it('applies 0.8% below the cap', () => {
    // $300.00 → 0.8% = $2.40.
    const fee = computeFee(30_000, 'us_bank_account', null);
    expect(fee.fee_cents).toBe(240);
    expect(fee.fee_kind).toBe('ach_processing');
    expect(fee.total_cents).toBe(30_240);
  });

  it('caps at $5.00', () => {
    // $5,000.00 → 0.8% = $40.00, capped to $5.00.
    const fee = computeFee(500_000, 'us_bank_account', null);
    expect(fee.fee_cents).toBe(ACH_FEE_CAP_CENTS);
  });

  it('is never called a surcharge', () => {
    const fee = computeFee(30_000, 'us_bank_account', null);
    expect(fee.fee_label).toBe(FEE_LABELS.ach_processing);
    expect(fee.fee_label.toLowerCase()).not.toContain('surcharge');
  });

  it('ignores card funding entirely for bank debits', () => {
    expect(computeFee(30_000, 'us_bank_account', 'credit').fee_cents).toBe(240);
  });
});

describe('the fee is computed on the amount actually being paid', () => {
  it('scales with a partial payment rather than the invoice total', () => {
    const full = computeFee(100_000, 'card', 'credit');
    const partial = computeFee(25_000, 'card', 'credit');
    expect(partial.fee_cents).toBeLessThan(full.fee_cents);
    expect(partial.total_cents).toBe(25_000 + partial.fee_cents);
  });
});

describe('input guards', () => {
  it.each([[0], [-1], [1.5], [NaN]])('rejects a care amount of %p', (bad) => {
    expect(() => computeFee(bad, 'card', 'credit')).toThrow();
  });
});
