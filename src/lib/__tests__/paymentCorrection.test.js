import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  canOfferCorrect, validateCorrection, pickedTotal, describeCorrection,
} from '@/lib/paymentEdit';

const read = (p) => fs.readFileSync(path.resolve(process.cwd(), p), 'utf8');
const sql = read('supabase/migrations/20261214171500_correct_contractor_payment_amount.sql');
const proof = read('supabase/tests/correct_contractor_payment_amount/01_rollback_test.sql');
const dialog = read('src/components/payments/RecordPaymentDialog.jsx');
const data = read('src/lib/paymentsData.js');

const ctx = {
  timecards: [{ id: 't1', amount: 190, addable: true }, { id: 't2', amount: 160, addable: true }],
  adjustments: [{ id: 'a1', signed_amount: -40 }, { id: 'a2', signed_amount: 25 }],
};

describe('canOfferCorrect', () => {
  it('offers it on a normal recorded payout', () => {
    expect(canOfferCorrect({ status: 'recorded', payment_type: 'contractor_payout', source: 'payments_ui' })).toBe(true);
  });
  it('hides it for voided, cleared, other types and backfills', () => {
    expect(canOfferCorrect({ status: 'voided' })).toBe(false);
    expect(canOfferCorrect({ status: 'cleared', payment_type: 'contractor_payout' })).toBe(false);
    expect(canOfferCorrect({ status: 'recorded', payment_type: 'placement_commission' })).toBe(false);
    expect(canOfferCorrect({ status: 'recorded', payment_type: 'contractor_payout', source: 'disbursement_backfill' })).toBe(false);
    expect(canOfferCorrect(null)).toBe(false);
  });
});

describe('validateCorrection', () => {
  it('needs something ticked', () => {
    expect(validateCorrection(ctx, { timecardIds: [], adjustmentIds: [], reason: 'x' })).toMatch(/at least one/);
  });
  it('needs a reason', () => {
    expect(validateCorrection(ctx, { timecardIds: ['t1'], adjustmentIds: [], reason: '  ' })).toBe('Say why you are correcting it.');
  });
  it('refuses a deduction on its own (it would lower the payment)', () => {
    expect(validateCorrection(ctx, { timecardIds: [], adjustmentIds: ['a1'], reason: 'x' })).toMatch(/not raise/);
  });
  it('passes a day with a reason', () => {
    expect(validateCorrection(ctx, { timecardIds: ['t1'], adjustmentIds: [], reason: 'late approval' })).toBeNull();
  });
});

it('adds up the picked days and adjustments', () => {
  expect(pickedTotal(ctx, ['t1', 't2'], ['a1'])).toEqual({ days: 2, dayGross: 350, adjNet: -40, total: 310 });
});

it('describes before and after in plain words', () => {
  expect(describeCorrection({
    worker: 'Shanice Downer',
    before: { days: 11, net_amount: 2090 }, after: { days: 12, net_amount: 2280 },
  })).toBe('Shanice Downer: 11 days $2,090.00 -> 12 days $2,280.00');
});

describe('migration safety properties', () => {
  it('has no amount parameter and defaults to a dry run', () => {
    const sig = sql.match(/function public\.correct_contractor_payment_amount\(([\s\S]*?)\)\s*returns/)[1];
    expect(sig).not.toMatch(/amount|gross|net/i);
    expect(sig).toMatch(/p_dry_run\s+boolean default true/);
  });
  it('is gated on can_run_payout and needs a typed reason', () => {
    expect((sql.match(/can_run_payout\(\)/g) || []).length).toBeGreaterThanOrEqual(3);
    expect(sql).toMatch(/needs a typed reason/);
  });
  it('attributes through effective_actor_uuid and never names the owner', () => {
    expect(sql).toMatch(/effective_actor_uuid\(auth\.uid\(\)\)/);
    for (const text of [sql, proof, dialog]) expect(text.replace(/troy@[\w.]+/gi, '')).not.toMatch(/troy/i);
  });
  it('revokes PUBLIC and anon on all four functions', () => {
    for (const f of [
      'contractor_payment_correct_block\\(uuid\\)',
      'get_contractor_payment_correction_context\\(uuid\\)',
      'correct_contractor_payment_amount\\(uuid, uuid\\[\\], uuid\\[\\], text, boolean\\)',
      'payout_default_pay_date\\(date, date\\)',
    ]) expect(sql).toMatch(new RegExp(`revoke all on function public\\.${f} from public, anon`));
  });
  it('never lowers: refuses unless the new net is higher', () => {
    expect(sql).toMatch(/v_new_net <= v_pay\.net_amount/);
  });
  it('reuses the Edit refusals (cleared / matched / backfill / placement / transport)', () => {
    expect(sql).toMatch(/contractor_payment_edit_block\(p_payment_id\)/);
  });
  it('uses Pacific dates, never bare current_date', () => {
    expect(sql).toMatch(/America\/Los_Angeles/);
    expect(sql).not.toMatch(/current_date|now\(\)::date/);
  });
  it('the proof ends in a rollback and checks the three real payments', () => {
    expect(proof).toMatch(/raise exception E'RESULT:/);
    for (const n of ['2090', '2280', '2340', '2520', '2080', '2240']) expect(proof).toContain(n);
  });
});

describe('screens', () => {
  it('the wrapper sends no amount', () => {
    const fn = data.match(/export async function correctContractorPaymentAmount[\s\S]*?\n}\n/)[0];
    expect(fn).not.toMatch(/p_amount|p_net|p_gross/);
  });
  it('Record Payment defaults the pay date to the payout day until the operator types one', () => {
    expect(dialog).toMatch(/getPayoutDefaultPayDate\(periodStart, periodEnd\)/);
    expect(dialog).toMatch(/payDateTouched/);
    expect(dialog).toMatch(/payoutDay\?\.pay_date \|\| todayLA\(\)/);
  });
});
