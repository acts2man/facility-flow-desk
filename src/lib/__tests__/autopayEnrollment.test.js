// Autopay enrollment rules (Autopay PR1 — enrollment + save payment method).
//
// The module under test lives with the edge functions
// (supabase/functions/_shared/autopay.ts) because that is where it runs —
// pay-portal composes the consent wording and flattens the saved method with
// it. It is imported here rather than duplicated, on the same reasoning as
// paymentFees.test.js: a second copy of these rules in src/ is the drift the
// test exists to prevent.
//
// Two of these are not style preferences:
//   * the consent sentence must carry the biller, the day, the fact that the
//     amount varies, and how to cancel — that is what makes it an authorization
//     for a recurring debit rather than a note;
//   * every card funding must enroll, prepaid included. Blocking prepaid would
//     lock out residents paid through SSI onto a prepaid card.

import { describe, it, expect } from 'vitest';
import {
  autopayMethodLabel,
  buildConsentText,
  describeStripeMethod,
  ordinal,
  parseChargeDay,
} from '../../../supabase/functions/_shared/autopay.ts';

describe('parseChargeDay', () => {
  it('accepts every day of the month', () => {
    for (let d = 1; d <= 31; d += 1) expect(parseChargeDay(d)).toBe(d);
  });

  it('rejects days outside 1-31', () => {
    expect(parseChargeDay(0)).toBeNull();
    expect(parseChargeDay(32)).toBeNull();
    expect(parseChargeDay(-5)).toBeNull();
  });

  it('rejects anything that is not an integer, including a numeric string', () => {
    // A client that cannot send a number cannot be trusted to have sent the
    // number the payer picked.
    expect(parseChargeDay('15')).toBeNull();
    expect(parseChargeDay(15.5)).toBeNull();
    expect(parseChargeDay(null)).toBeNull();
    expect(parseChargeDay(undefined)).toBeNull();
    expect(parseChargeDay(NaN)).toBeNull();
  });
});

describe('ordinal', () => {
  it('handles the teens exception', () => {
    expect(ordinal(11)).toBe('11th');
    expect(ordinal(12)).toBe('12th');
    expect(ordinal(13)).toBe('13th');
  });

  it('handles the ordinary cases', () => {
    expect(ordinal(1)).toBe('1st');
    expect(ordinal(2)).toBe('2nd');
    expect(ordinal(3)).toBe('3rd');
    expect(ordinal(4)).toBe('4th');
    expect(ordinal(21)).toBe('21st');
    expect(ordinal(31)).toBe('31st');
  });
});

describe('buildConsentText', () => {
  const text = buildConsentText('Abounding Peace LLC', 5);

  it('names the biller, not a hardcoded organisation', () => {
    expect(text).toContain('Abounding Peace LLC');
    // Each LLC bills under its own name on its own Stripe account.
    expect(buildConsentText('Legacy Lane LLC', 5)).toContain('Legacy Lane LLC');
  });

  it('names the day and the charge time', () => {
    expect(text).toContain('5th of each month');
    expect(text).toContain('1:00 PM Pacific');
  });

  it('says the amount varies rather than naming a fixed sum', () => {
    expect(text).toContain('vary from month to month');
    expect(text).not.toMatch(/\$\d/);
  });

  it('says how to cancel', () => {
    expect(text.toLowerCase()).toContain('cancel');
  });

  it('explains the short-month rule only when the day can be missing', () => {
    expect(buildConsentText('X', 28)).not.toContain('last day of that month');
    expect(buildConsentText('X', 31)).toContain('last day of that month');
    expect(buildConsentText('X', 29)).toContain('last day of that month');
  });

  it('falls back to a neutral noun rather than an empty gap', () => {
    expect(buildConsentText('', 1)).toContain('the facility');
  });
});

describe('describeStripeMethod', () => {
  it('records card funding without gating on it — prepaid enrolls', () => {
    for (const funding of ['credit', 'debit', 'prepaid', 'unknown']) {
      const facts = describeStripeMethod({
        type: 'card',
        card: { funding, last4: '4242', brand: 'visa' },
      });
      expect(facts).not.toBeNull();
      expect(facts.method_kind).toBe('card');
      expect(facts.card_funding).toBe(funding);
    }
  });

  it('puts the bank name where a card brand goes, so one label renders both', () => {
    const facts = describeStripeMethod({
      type: 'us_bank_account',
      us_bank_account: { last4: '6789', bank_name: 'Wells Fargo' },
    });
    expect(facts).toEqual({
      method_kind: 'us_bank_account',
      card_funding: null,
      method_last4: '6789',
      method_brand: 'Wells Fargo',
    });
  });

  it('refuses any method type autopay does not support', () => {
    expect(describeStripeMethod({ type: 'link' })).toBeNull();
    expect(describeStripeMethod({ type: 'cashapp' })).toBeNull();
    expect(describeStripeMethod(null)).toBeNull();
    expect(describeStripeMethod({})).toBeNull();
  });

  it('tolerates a method Stripe returned with missing detail', () => {
    const facts = describeStripeMethod({ type: 'card', card: {} });
    expect(facts).toEqual({
      method_kind: 'card',
      card_funding: null,
      method_last4: null,
      method_brand: null,
    });
  });
});

describe('autopayMethodLabel', () => {
  it('renders a card', () => {
    expect(autopayMethodLabel({
      method_kind: 'card', card_funding: 'credit', method_last4: '4242', method_brand: 'visa',
    })).toBe('Visa ••••4242');
  });

  it('renders a bank account', () => {
    expect(autopayMethodLabel({
      method_kind: 'us_bank_account', card_funding: null, method_last4: '6789', method_brand: 'Wells Fargo',
    })).toBe('Wells Fargo ••••6789');
  });

  it('degrades to a generic noun rather than a dangling bullet run', () => {
    expect(autopayMethodLabel({
      method_kind: 'card', card_funding: null, method_last4: null, method_brand: null,
    })).toBe('Card');
    expect(autopayMethodLabel({
      method_kind: 'us_bank_account', card_funding: null, method_last4: null, method_brand: null,
    })).toBe('Bank account');
  });
});
