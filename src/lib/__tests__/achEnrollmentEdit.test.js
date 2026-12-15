import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  sanitizeLast4Input, looksLikeBankName, bankingMixupWarnings, buildBankingUpdatePayload,
} from '../achEnrollmentData';

describe('sanitizeLast4Input', () => {
  it('keeps digits only, at most four', () => {
    expect(sanitizeLast4Input('12a3-45')).toBe('1234');
    expect(sanitizeLast4Input('abcd')).toBe('');
    expect(sanitizeLast4Input(null)).toBe('');
  });
});

describe('bankingMixupWarnings', () => {
  it('warns when the bank name has a comma', () => {
    expect(bankingMixupWarnings({ bank_name: 'Peti, Ateilaite', payee_name_at_bank: 'Wells Fargo' })).toHaveLength(2);
    expect(bankingMixupWarnings({ bank_name: 'Doe, Jane', payee_name_at_bank: 'Doe, Jane' })).toHaveLength(1);
  });
  it('warns when the payee box holds only a bank', () => {
    for (const v of ['Wells Fargo', 'wells fargo', 'Chase Bank', 'Bank of America', 'Golden 1 Credit Union', 'Some Local Bank']) {
      expect(looksLikeBankName(v)).toBe(true);
    }
  });
  it('stays quiet for a normal pair and for a person-style payee', () => {
    expect(bankingMixupWarnings({ bank_name: 'Wells Fargo', payee_name_at_bank: 'Downer, Shanice' })).toEqual([]);
    expect(looksLikeBankName('Chase Johnson')).toBe(false);
    expect(looksLikeBankName('')).toBe(false);
  });
});

describe('buildBankingUpdatePayload', () => {
  const stored = { bank_name: 'Wells Fargo', payee_name_at_bank: 'Downer, Shanice', account_last4: '9368', status: 'active', approved_on: '2026-08-05' };
  it('includes only changed fields and never status or dates', () => {
    const r = buildBankingUpdatePayload({ bank_name: 'Wells Fargo', payee_name_at_bank: 'Downer, Shanice', account_last4: '1234' }, stored);
    expect(r.ok).toBe(true);
    expect(r.payload).toEqual({ account_last4: '1234' });
    expect(r.changes).toEqual([{ field: 'account_last4', old: '9368', new: '1234' }]);
    expect(Object.keys(r.payload)).not.toContain('status');
    expect(Object.keys(r.payload)).not.toContain('approved_on');
  });
  it('reports no changes when nothing moved', () => {
    expect(buildBankingUpdatePayload(stored, stored).changes).toEqual([]);
  });
  it('rejects a last 4 that is not exactly four digits, or blank over a stored one', () => {
    expect(buildBankingUpdatePayload({ ...stored, account_last4: '123' }, stored).ok).toBe(false);
    expect(buildBankingUpdatePayload({ ...stored, account_last4: '12ab' }, stored).ok).toBe(false);
    expect(buildBankingUpdatePayload({ ...stored, account_last4: '' }, stored).ok).toBe(false);
  });
  it('allows a blank last 4 when none is stored, and trims names', () => {
    const r = buildBankingUpdatePayload({ bank_name: '  Chase ', payee_name_at_bank: '', account_last4: '' }, { bank_name: null, payee_name_at_bank: null, account_last4: null });
    expect(r).toMatchObject({ ok: true, payload: { bank_name: 'Chase' } });
  });
});

describe('structure', () => {
  const card = fs.readFileSync(path.join(process.cwd(), 'src/components/payments/StaffAchPayeeCard.jsx'), 'utf8');
  const sql = fs.readFileSync(path.join(process.cwd(), 'supabase/migrations/20261113221500_ach_enrollment_audit_and_banking_guard.sql'), 'utf8')
    .replace(/^\s*--.*$/gm, '');
  it('the card gates Edit on the same predicate as the ACH Setups page', () => {
    expect(card).toContain('canAccessAchSetup(user?.role)');
  });
  it('the card never writes a person name and never shows a bare LLC code', () => {
    expect(card).not.toMatch(/Troy Johnson/);
    expect(card).toContain('Company name not found');
  });
  it('the migration audits the table and guards only the three banking columns on active rows', () => {
    expect(sql).toMatch(/trg_audit_staff_llc_ach_enrollment[\s\S]*record_audit_event\(\)/);
    expect(sql).toMatch(/old\.status is distinct from 'active'/);
    expect(sql).toMatch(/current_user not in \('authenticated', 'anon'\)/);
    expect(sql).toMatch(/up\.role = 'admin'/);
    expect(sql).not.toMatch(/\bdrop\b/i);
  });
});
