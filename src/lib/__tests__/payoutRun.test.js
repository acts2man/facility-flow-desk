import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  METHOD_REFERENCE,
  REGISTER_METHOD,
  NO_VENDOR_WARNING,
  methodConfig,
  referenceRequiredFor,
  entryWarnings,
  canMarkPaid,
  canVoid,
  isVoided,
  validateMarkPaid,
} from '../payoutRun.js';
import { PAYMENT_METHODS } from '../payoutRunState.js';

// ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
// Marking a worker paid now writes three rows in one transaction: the payout
// entry, the check_register row the bank reconciliation reads, and the
// contractor_payment row the 1099 reads. The rules below are what the operator
// sees before that happens, and what the database will accept when it does.
//
// This file was rewritten when the branch was rebased onto #713. It used to
// cover a SECOND payout screen at /payout-run with its own vocabulary
// (unpaid | paid | voided). That screen is gone and its vocabulary with it —
// everything now speaks #713's pending | sent | cleared | returned | voided.

const MIGRATION = fs.readFileSync(
  path.join(process.cwd(), 'supabase/migrations/20260903120000_payout_run_writes_check_register.sql'),
  'utf8',
);
// SQL line comments quote the OLD vocabulary while explaining the rebase, so a
// "must not appear" assertion has to look at the code alone.
const code = (sql) => sql.replace(/^\s*--.*$/gm, '');

describe('the payout run speaks #713 vocabulary, not its own', () => {
  it('treats NULL and pending alike as "never paid"', () => {
    // Every entry that predates #713's column carries NULL. Reading that as
    // anything but "not yet paid" would either hide it from the run or let it
    // be paid twice.
    expect(canMarkPaid({ payment_status: null, llc_id: 'LLC-0001', net_disbursement: 100 })).toBe(true);
    expect(canMarkPaid({ payment_status: 'pending', llc_id: 'LLC-0001', net_disbursement: 100 })).toBe(true);
  });

  it('refuses to re-mark a payout that already went out', () => {
    for (const status of ['sent', 'cleared', 'returned', 'voided']) {
      expect(canMarkPaid({ payment_status: status, llc_id: 'LLC-0001', net_disbursement: 100 }))
        .toBe(false);
    }
  });

  it('never lets a payout with no paying company be marked paid', () => {
    // check_register.llc_id is NOT NULL and the LLC is what makes the payment
    // attributable to a 1099 issuer. Postgres refuses this outright.
    expect(canMarkPaid({ payment_status: 'pending', llc_id: null, net_disbursement: 100 })).toBe(false);
  });

  it('never lets a zero or negative net be paid', () => {
    // A net of zero means the payout was fully consumed by a loan deduction or
    // an adjustment — a payment of nothing, not a reason to cut a check.
    expect(canMarkPaid({ payment_status: 'pending', llc_id: 'LLC-0001', net_disbursement: 0 })).toBe(false);
    expect(canMarkPaid({ payment_status: 'pending', llc_id: 'LLC-0001', net_disbursement: -5 })).toBe(false);
  });

  it('only offers void and reissue on a payment that actually went out', () => {
    expect(canVoid({ payment_status: 'sent' })).toBe(true);
    expect(canVoid({ payment_status: 'cleared' })).toBe(true);
    // Nothing to void.
    expect(canVoid({ payment_status: 'pending' })).toBe(false);
    expect(canVoid({ payment_status: null })).toBe(false);
    // Already voided — reissue writes a new pair rather than reviving this one.
    expect(canVoid({ payment_status: 'voided' })).toBe(false);
    expect(isVoided({ payment_status: 'voided' })).toBe(true);
  });

  it('carries no trace of the retired unpaid/paid vocabulary', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'src/lib/payoutRun.js'), 'utf8');
    expect(src).not.toMatch(/['"]unpaid['"]/);
    expect(code(MIGRATION)).not.toMatch(/['"]unpaid['"]/);
  });
});

describe('what the operator is told before the money moves', () => {
  const ok = {
    vendor_id: 'v1', bank_account_id: 'b1', llc_id: 'LLC-0001',
    llc_name: 'Abounding Peace LLC', net_disbursement: 250,
  };

  it('says nothing when the payment will reconcile cleanly', () => {
    expect(entryWarnings(ok)).toEqual([]);
  });

  it('names the missing vendor rather than skipping or inventing one', () => {
    // All 80 active caregivers already have a vendor row. When one does not,
    // the payment is still recorded and the run says why it will not match.
    expect(entryWarnings({ ...ok, vendor_id: null })).toContain(NO_VENDOR_WARNING);
  });

  it('names the COMPANY, never a bare LLC code, when no bank account resolves', () => {
    const [w] = entryWarnings({ ...ok, bank_account_id: null });
    expect(w).toContain('Abounding Peace LLC');
    expect(w).not.toContain('LLC-0001');
  });

  it('falls back to the code only when the company name is genuinely unknown', () => {
    const [w] = entryWarnings({ ...ok, bank_account_id: null, llc_name: null });
    expect(w).toContain('LLC-0001');
  });

  it('warns rather than blocks — a payout that cannot reconcile still happened', () => {
    const warnings = entryWarnings({ ...ok, vendor_id: null, bank_account_id: null });
    expect(warnings).toHaveLength(2);
    // Still payable: refusing to record it would put the CRM further from the
    // truth, not closer.
    expect(canMarkPaid({ ...ok, vendor_id: null, bank_account_id: null, payment_status: 'pending' }))
      .toBe(true);
  });
});

describe('the reference rules match what Postgres will accept', () => {
  it('requires a number for a live check and for nothing else', () => {
    expect(referenceRequiredFor('live_check')).toBe(true);
    for (const m of ['direct_deposit', 'zelle', 'cash', 'other']) {
      expect(referenceRequiredFor(m)).toBe(false);
    }
  });

  it('rejects a live check with no number', () => {
    expect(validateMarkPaid({ method: 'live_check', reference: '   ' }))
      .toBe('A live check needs its check number.');
    expect(validateMarkPaid({ method: 'live_check', reference: '2185' })).toBeNull();
  });

  it('accepts every other method with no reference at all', () => {
    // An ACH trace is sometimes only available the next day and cash often has
    // no reference. The database records a placeholder and warns.
    expect(validateMarkPaid({ method: 'direct_deposit' })).toBeNull();
    expect(validateMarkPaid({ method: 'cash' })).toBeNull();
  });

  it('demands a method, and refuses one the constraint would reject', () => {
    expect(validateMarkPaid({})).toBe('Choose how this payout was made.');
    expect(validateMarkPaid({ method: 'venmo' })).toBe('Unknown payment method.');
  });

  it('covers exactly the methods the shared vocabulary offers', () => {
    // A method offered by the picker with no reference config would render a
    // blank field label; one configured here but not offered is dead code.
    expect(Object.keys(METHOD_REFERENCE).sort())
      .toEqual(PAYMENT_METHODS.map((m) => m.value).sort());
  });

  it('gives an unknown method a neutral config instead of throwing', () => {
    expect(methodConfig('venmo')).toEqual({ referenceLabel: 'Reference', referenceRequired: false });
  });
});

describe('the run and the register speak different method names, mapped once', () => {
  it('maps direct_deposit onto the register word for it', () => {
    // The register says 'ach' where the payout run says 'direct_deposit'.
    expect(REGISTER_METHOD.direct_deposit).toBe('ach');
  });

  it('mirrors payout_register_method() exactly', () => {
    // If these drift, the run tells the operator one thing and the register
    // records another.
    const fn = MIGRATION.slice(
      MIGRATION.indexOf('FUNCTION public.payout_register_method'),
      MIGRATION.indexOf('FUNCTION public.payout_ledger_method'),
    );
    for (const [runWord, registerWord] of Object.entries(REGISTER_METHOD)) {
      expect(fn).toContain(`'${runWord}'`);
      expect(fn).toContain(`'${registerWord}'`);
    }
  });
});

describe('the migration reconciles with #713 rather than fighting it', () => {
  it('re-declares none of #713\'s payment columns', () => {
    // ADD COLUMN IF NOT EXISTS would silently no-op, but the CHECK constraint
    // beside it would NOT — two differently-named constraints would both be
    // live and their intersection is only 'voided', failing every write.
    for (const col of [
      'payment_method', 'paid_date', 'payment_reference', 'payment_status',
      'paid_by', 'paid_at', 'matched_bank_transaction_id', 'payment_note',
    ]) {
      expect(code(MIGRATION)).not.toMatch(
        new RegExp(`ADD COLUMN IF NOT EXISTS\\s+${col}\\b`),
      );
    }
  });

  it('adds no CHECK constraint on payment_status or payment_method', () => {
    expect(code(MIGRATION)).not.toMatch(/ADD CONSTRAINT\s+disbursement_entry_payment_(status|method)/);
  });

  it('adds only the link and lineage columns it actually owns', () => {
    for (const col of [
      'check_register_id', 'contractor_payment_id',
      'voided_at', 'voided_reason', 'reissued_from_entry_id',
    ]) {
      expect(MIGRATION).toContain(`ADD COLUMN IF NOT EXISTS ${col}`);
    }
    expect(MIGRATION).toContain('ADD COLUMN IF NOT EXISTS disbursement_entry_id uuid');
  });

  it('replaces get_payout_run_entries in place instead of overloading it', () => {
    // #713 ships (uuid). A (date, date) version would be an OVERLOAD, leaving
    // PostgREST two same-named functions to choose between.
    expect(MIGRATION).toContain('CREATE OR REPLACE FUNCTION public.get_payout_run_entries(p_batch_id uuid)');
    expect(code(MIGRATION)).not.toMatch(/FUNCTION public\.get_payout_run_entries\(\s*\n?\s*p_period_start/);
  });

  it('keeps #713\'s 22 output columns, in order, ahead of the new ones', () => {
    // PayoutRunDetail.jsx already reads these.
    const sig = MIGRATION.slice(
      MIGRATION.indexOf('CREATE OR REPLACE FUNCTION public.get_payout_run_entries(p_batch_id uuid)'),
      MIGRATION.indexOf('LANGUAGE plpgsql STABLE SECURITY DEFINER'),
    );
    const original = [
      'entry_id', 'staff_id', 'staff_name', 'facility_name', 'llc_id', 'llc_name',
      'pay_basis', 'rate', 'days_worked', 'gross_disbursement', 'adjustments_total',
      'net_disbursement', 'default_method', 'payment_method', 'paid_date',
      'payment_reference', 'payment_status', 'payment_note', 'paid_at',
      'paid_by_name', 'vendor_id', 'vendor_name',
    ];
    let cursor = -1;
    for (const col of original) {
      const at = sig.indexOf(`${col} `);
      expect(at, `${col} must still be in the result`).toBeGreaterThan(cursor);
      cursor = at;
    }
    for (const added of ['check_register_id', 'voided_at', 'bank_accounts']) {
      expect(sig.indexOf(added)).toBeGreaterThan(cursor);
    }
  });

  it('DROPs payout_run_mark_paid before recreating it with two more arguments', () => {
    const dropAt = MIGRATION.indexOf(
      'DROP FUNCTION IF EXISTS public.payout_run_mark_paid(uuid, uuid[], text, date, text, text, text)');
    const createAt = MIGRATION.indexOf('CREATE OR REPLACE FUNCTION public.payout_run_mark_paid(');
    expect(dropAt).toBeGreaterThanOrEqual(0);
    expect(createAt).toBeGreaterThan(dropAt);
  });
});

describe('one way to mark a worker paid, and it reaches the bank', () => {
  const markPaid = MIGRATION.slice(
    MIGRATION.indexOf('CREATE OR REPLACE FUNCTION public.payout_run_mark_paid('),
    MIGRATION.indexOf('COMMENT ON FUNCTION public.payout_run_mark_paid'),
  );

  it('writes the register row by calling the per-entry primitive', () => {
    // Not by duplicating the insert — two code paths writing check_register is
    // how they drift.
    expect(markPaid).toContain('public.mark_disbursement_entry_paid(');
  });

  it('still settles the timecards, status and batch id together', () => {
    // #713's whole point: 2,190 timecards say 'paid' with a NULL batch id.
    expect(markPaid).toContain("set status = 'paid', disbursement_batch_id = p_batch_id");
  });

  it('still refuses to pay a run that is not approved', () => {
    expect(markPaid).toContain("public.payout_run_next_state(b.status) is distinct from 'paid'");
  });

  it('reports per-worker warnings by name', () => {
    // "no vendor record" is useless on a 30-person direct-deposit batch if it
    // does not say who.
    expect(markPaid).toContain("'worker', v_one->>'worker'");
  });
});

describe('an ACH batch trace is shared; a check number is not', () => {
  const markEntry = MIGRATION.slice(
    MIGRATION.indexOf('CREATE OR REPLACE FUNCTION public.mark_disbursement_entry_paid('),
    MIGRATION.indexOf('COMMENT ON FUNCTION public.mark_disbursement_entry_paid'),
  );

  it('scopes the duplicate-reference block to live checks only', () => {
    // #713 pays the whole direct-deposit group in one action under one trace.
    // An unscoped guard would fail every worker after the first.
    expect(markEntry).toContain("IF p_payment_method = 'live_check' AND v_bank_id IS NOT NULL AND EXISTS (");
  });

  it('still blocks a duplicate check number on the same account', () => {
    expect(markEntry).toContain('is already recorded on that bank account');
    expect(markEntry).toContain("cr.status <> 'void'");
  });
});

describe('the void cascade runs both ways and cannot ping-pong', () => {
  it('voids the payout when the register row is voided', () => {
    const tg = MIGRATION.slice(
      MIGRATION.indexOf('FUNCTION public.tg_check_register_void_cascade'),
      MIGRATION.indexOf('FUNCTION public.tg_disbursement_entry_void_cascade'),
    );
    expect(tg).toContain("SET payment_status = 'voided'");
    expect(tg).toContain("AND payment_status <> 'voided'"); // settles after one hop
    expect(tg).toContain('UPDATE contractor_payment');      // the 1099 row too
  });

  it('voids the register row when the payout is voided', () => {
    const tg = MIGRATION.slice(MIGRATION.indexOf('FUNCTION public.tg_disbursement_entry_void_cascade'));
    expect(tg).toContain("SET status        = 'void',");
    expect(tg).toContain("AND status <> 'void'");
  });

  it('drops voided payouts out of the year-end summary', () => {
    // Without this a reissue double-counts the period, because the reissue
    // writes a second entry.
    expect(MIGRATION).toContain("AND COALESCE(de.payment_status, 'pending') <> 'voided'");
  });
});

describe('the payout run has one gate, and it is the pay-rate tier', () => {
  it('routes assert_payout_run_access through can_run_payout', () => {
    // #713 gated on has_finance_access(). These screens expose per-worker pay
    // RATES, which payRateVisibility.js keeps out of accounting's reach
    // everywhere else.
    const fn = MIGRATION.slice(MIGRATION.indexOf('CREATE OR REPLACE FUNCTION public.assert_payout_run_access()'));
    expect(fn).toContain('if not public.can_run_payout() then');
    expect(fn).not.toContain('has_finance_access');
  });

  it('names the pay-rate tier and nothing wider', () => {
    expect(MIGRATION).toContain("ARRAY['app_manager','executive_director','office_manager']");
  });
});

describe('there is exactly one payout screen', () => {
  const repo = process.cwd();
  it('has no second page, route, or data module', () => {
    expect(fs.existsSync(path.join(repo, 'src/pages/PayoutRun.jsx'))).toBe(false);
    expect(fs.existsSync(path.join(repo, 'src/lib/payoutRunData.js'))).toBe(false);
    for (const f of ['src/AuthenticatedRoutes.jsx', 'src/lib/navConfig.js',
                     'src/lib/permissions.js', 'src/lib/searchablePages.js']) {
      const src = fs.readFileSync(path.join(repo, f), 'utf8');
      // /payout-runs is #713's and must survive; /payout-run must not.
      expect(src).not.toMatch(/["']\/payout-run["']/);
    }
  });

  it('keeps #713\'s route', () => {
    const src = fs.readFileSync(path.join(repo, 'src/AuthenticatedRoutes.jsx'), 'utf8');
    expect(src).toContain('"/payout-runs"');
  });
});
