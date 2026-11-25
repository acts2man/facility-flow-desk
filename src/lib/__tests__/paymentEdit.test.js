import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  canOfferEdit, referenceAfterMethodChange, validateEdit, hasChanges, describePayment, referenceRequiredFor,
} from '@/lib/paymentEdit';

const sql = fs.readFileSync(
  path.resolve(process.cwd(), 'supabase/migrations/20261125001000_edit_contractor_payment.sql'), 'utf8');

const ctx = { method: 'ach', reference: 'WF-111626-S', pay_date: '2026-11-16', bank_account_id: 'b1' };
const ok = { method: 'check', reference: '1410', payDate: '2026-11-24', bankAccountId: '', reason: 'Paid by live check' };

describe('canOfferEdit', () => {
  it('offers Edit on a normal recorded payout', () => {
    expect(canOfferEdit({ status: 'recorded', payment_type: 'contractor_payout', source: 'payments_ui' })).toBe(true);
  });
  it('hides it for voided, placement and backfill rows', () => {
    expect(canOfferEdit({ status: 'voided' })).toBe(false);
    expect(canOfferEdit({ status: 'recorded', payment_type: 'placement_commission' })).toBe(false);
    expect(canOfferEdit({ status: 'recorded', source: 'disbursement_backfill' })).toBe(false);
    expect(canOfferEdit({ status: 'recorded', source: 'check_register_backfill' })).toBe(false);
    expect(canOfferEdit(null)).toBe(false);
  });
});

describe('reference handling', () => {
  it('clears the number when ACH becomes Check, never fills it', () => {
    expect(referenceAfterMethodChange('ach', 'check', 'WF-111626-S')).toBe('');
    expect(referenceAfterMethodChange('check', 'ach', '1410')).toBe('');
  });
  it('keeps it when the method is unchanged', () => {
    expect(referenceAfterMethodChange('ach', 'ach', 'X1')).toBe('X1');
  });
  it('requires a number for check and ach only', () => {
    expect(referenceRequiredFor('check')).toBe(true);
    expect(referenceRequiredFor('ach')).toBe(true);
    expect(referenceRequiredFor('cash')).toBe(false);
  });
});

describe('validateEdit', () => {
  it('passes the Tevita case', () => { expect(validateEdit(ctx, ok)).toBeNull(); });
  it('needs a check number', () => {
    expect(validateEdit(ctx, { ...ok, reference: ' ' })).toBe('Enter the check number.');
  });
  it('needs a reason', () => {
    expect(validateEdit(ctx, { ...ok, reason: '' })).toBe('Say why you are changing it.');
  });
  it('needs a date', () => {
    expect(validateEdit(ctx, { ...ok, payDate: '' })).toBe('Enter the date it was paid.');
  });
  it('refuses nothing-to-change', () => {
    expect(validateEdit(ctx, { method: 'ach', reference: 'WF-111626-S', payDate: '2026-11-16', bankAccountId: '', reason: 'x' }))
      .toBe('Nothing to change.');
    expect(hasChanges(ctx, ok)).toBe(true);
  });
});

it('describes before/after', () => {
  expect(describePayment({ method: 'ach', reference: 'WF-111626-S' })).toBe('ACH WF-111626-S');
  expect(describePayment({ method: 'check', reference: '1410' })).toBe('Check 1410');
});

describe('migration safety properties', () => {
  it('takes no amount parameter', () => {
    const sig = sql.match(/function public\.edit_contractor_payment\(([\s\S]*?)\)\s*returns/i)[1];
    expect(sig).not.toMatch(/amount|gross|net/i);
  });
  it('defaults to a dry run', () => { expect(sql).toMatch(/p_dry_run\s+boolean\s+default\s+true/i); });
  it('revokes public/anon on every function it creates', () => {
    for (const fn of ['contractor_payment_edit_block', 'get_contractor_payment_edit_context', 'edit_contractor_payment']) {
      expect(sql).toMatch(new RegExp(`revoke[\\s\\S]{0,80}${fn}[\\s\\S]{0,160}(public|anon)`, 'i'));
    }
  });
  it('gates on can_run_payout and uses the mapped actor', () => {
    expect(sql).toMatch(/can_run_payout\(\)/);
    expect(sql).toMatch(/effective_actor_uuid\(auth\.uid\(\)\)/);
  });
  it('writes the enrolment note only inside the rollback block', () => {
    const upd = sql.indexOf('update staff_llc_ach_enrollment');
    const start = sql.indexOf('begin', sql.indexOf('PAYUI'));
    expect(upd).toBeGreaterThan(-1);
    expect(upd).toBeGreaterThan(start);
  });
  it('never writes the owner name', () => { expect(sql).not.toMatch(/troy/i); });
});
