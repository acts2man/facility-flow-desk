// ============================================================================
// Recording a payment refreshes EVERY screen that lists who is owed.
//
// ── THE DEFECT ──────────────────────────────────────────────────────────────
// 2026-09-08, Rupeni Nakauciri, Loving Legacy Senior Care, 08/22–09/04. A $960
// payment at 18:53:09 settled all four of his timecards. His row stayed on the
// list he was recorded from; the operator read that as a failed save; a second
// $320 payment went in 29 seconds later and settled nothing. Pene Rokovada's
// $380 row stayed on Payout Preview after her $260 payment the same way.
//
// Each screen was invalidating a hand-kept list of keys from its own
// onRecorded handler. Three of the keys StaffDetail invalidated did not even
// match a live query. A list like that is stale the day a query is added.
//
// ── THE FIX, PINNED HERE ────────────────────────────────────────────────────
//   1. Every who-is-owed / what-was-paid query is keyed under ONE root.
//   2. The two payment writes invalidate that root, by prefix, from the
//      mutation's onSuccess — not from a dialog's close handler.
//   3. No component writes one of the retired bare keys, and no component
//      calls the two write functions except through the hooks.
//
// The structural checks read the source files: this suite has no DOM and no
// Supabase, and what they guard is exactly the kind of drift a screen added
// next month would introduce.
// ============================================================================
import { describe, it, expect, vi } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  PAYOUT_ROOT, payoutKeys, invalidatePayoutQueries, contractorPaymentWasRecorded,
} from '../payoutQueries';

const SRC = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(SRC, rel), 'utf8');

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (name !== '__tests__') walk(p, out); }
    else if (/\.(jsx?|tsx?)$/.test(name)) out.push(p);
  }
  return out;
}

describe('payoutKeys — one root for everything that lists who is owed', () => {
  const sample = {
    all: payoutKeys.all(),
    outstanding: payoutKeys.outstanding(),
    outstandingForStaff: payoutKeys.outstandingForStaff('rupeni'),
    preview: payoutKeys.preview('2026-08-22', '2026-09-04'),
    runs: payoutKeys.runs('2026-08-22', '2026-09-04'),
    runEntries: payoutKeys.runEntries('batch-1'),
    unbackedPaid: payoutKeys.unbackedPaid(),
    adjustments: payoutKeys.adjustments('rupeni', 'LLC-0009'),
    loanAttachments: payoutKeys.loanAttachments('2026-08-22', '2026-09-04'),
    staffLoans: payoutKeys.staffLoans('rupeni'),
    staffLoansDetail: payoutKeys.staffLoansDetail('rupeni'),
    loansOverview: payoutKeys.loansOverview('LLC-0009', 'active'),
    staffTimecards: payoutKeys.staffTimecards('rupeni'),
    history: payoutKeys.history(),
    paymentsForPeriod: payoutKeys.paymentsForPeriod({
      staffId: 'rupeni', llcId: 'LLC-0009', periodStart: '2026-08-22', periodEnd: '2026-09-04',
    }),
    staffHistory: payoutKeys.staffHistory('rupeni'),
    staff1099: payoutKeys.staff1099('rupeni'),
  };

  it('every builder in payoutKeys is exercised above', () => {
    expect(Object.keys(sample).sort()).toEqual(Object.keys(payoutKeys).sort());
  });

  it('every key starts with the root, so one prefix invalidation reaches it', () => {
    for (const [name, key] of Object.entries(sample)) {
      expect(Array.isArray(key), name).toBe(true);
      expect(key[0], name).toBe(PAYOUT_ROOT);
    }
  });

  it('keys are distinct from each other — no two screens share a cache entry', () => {
    const seen = new Set(Object.values(sample).map((k) => JSON.stringify(k)));
    expect(seen.size).toBe(Object.keys(sample).length);
  });

  it('a partial key is a real prefix of its scoped form', () => {
    const prefix = (a, b) => a.every((seg, i) => seg === b[i]);
    expect(prefix(payoutKeys.outstanding(), payoutKeys.outstandingForStaff('x'))).toBe(true);
    expect(prefix(payoutKeys.loansOverview(), payoutKeys.loansOverview('LLC-0009', 'active'))).toBe(true);
    expect(prefix(payoutKeys.all(), payoutKeys.staff1099('x'))).toBe(true);
  });

  it('the any-company and one-company period readers do not collide', () => {
    const args = { staffId: 'r', periodStart: '2026-08-22', periodEnd: '2026-09-04' };
    expect(payoutKeys.paymentsForPeriod(args))
      .not.toEqual(payoutKeys.paymentsForPeriod({ ...args, llcId: 'LLC-0009' }));
  });

  it('builders return fresh arrays — a caller mutating one cannot poison the next', () => {
    const a = payoutKeys.outstanding();
    a.push('x');
    expect(payoutKeys.outstanding()).toEqual([PAYOUT_ROOT, 'outstanding']);
  });
});

describe('invalidatePayoutQueries — one call, by prefix', () => {
  it('invalidates the root and nothing narrower', () => {
    const qc = { invalidateQueries: vi.fn().mockResolvedValue(undefined) };
    invalidatePayoutQueries(qc);
    expect(qc.invalidateQueries).toHaveBeenCalledTimes(1);
    expect(qc.invalidateQueries).toHaveBeenCalledWith({ queryKey: [PAYOUT_ROOT] });
  });

  it('returns the client promise, so a caller can wait for the refetch before its toast', async () => {
    let resolved = false;
    const qc = { invalidateQueries: () => new Promise((r) => setTimeout(() => { resolved = true; r(); }, 0)) };
    await invalidatePayoutQueries(qc);
    expect(resolved).toBe(true);
  });
});

describe('contractorPaymentWasRecorded — only a real write refreshes the screens', () => {
  const ok = { ok: true, timecards_marked: 4 };
  it('a dry run wrote nothing, whatever it returned', () => {
    expect(contractorPaymentWasRecorded(ok, { dryRun: true })).toBe(false);
    // The RPC and the data-layer wrapper both DEFAULT to a dry run.
    expect(contractorPaymentWasRecorded(ok, {})).toBe(false);
    expect(contractorPaymentWasRecorded(ok, undefined)).toBe(false);
  });
  it('a validation refusal ({ ok: false }) wrote nothing', () => {
    expect(contractorPaymentWasRecorded({ ok: false, error: 'A check needs its check number.' }, { dryRun: false })).toBe(false);
    expect(contractorPaymentWasRecorded(null, { dryRun: false })).toBe(false);
  });
  it('a non-dry-run ok result is a recorded payment', () => {
    expect(contractorPaymentWasRecorded(ok, { dryRun: false })).toBe(true);
  });
});

describe('the hooks — invalidation lives in onSuccess, by prefix', () => {
  const hooks = read('hooks/usePayoutMutations.js');

  it('wrap exactly the two write functions', () => {
    expect(hooks).toMatch(/mutationFn:\s*recordContractorPayment/);
    expect(hooks).toMatch(/mutationFn:\s*markPayoutRunPaid/);
  });

  it('invalidate the shared root from onSuccess, never a named key', () => {
    expect(hooks).toMatch(/onSuccess:[\s\S]*invalidatePayoutQueries\(qc\)/);
    expect(hooks).not.toMatch(/invalidateQueries\(\s*\{\s*queryKey:\s*\[\s*["']/);
  });

  it('skip the refetch for a dry run or an ok:false result', () => {
    expect(hooks).toMatch(/contractorPaymentWasRecorded\(result, variables\)/);
  });
});

describe('the screens — no bare keys, no direct writes, no parent-side invalidation lists', () => {
  const files = walk(join(SRC, 'components')).concat(walk(join(SRC, 'pages')), walk(join(SRC, 'hooks')));
  const rel = (p) => p.slice(SRC.length + 1);

  // The keys the screens used before the root existed. Each was invalidated
  // from some handlers and not others; none can be written by a component now.
  const RETIRED = [
    'outstanding-payouts', 'sched-payout', 'payout-runs', 'payout-run-entries',
    'staff-payment-history', 'staff-1099-totals', 'unbacked-paid',
    'payments-dupes', 'payments-period-any-llc', 'payments-adjustments',
    'payments-loans', 'payments-loan-attachments',
    'staff-loans', 'staff-loans-detail', 'loans-overview', 'staff-timecards',
  ];
  // The contractor-payment History key. "payment-history" is ALSO a resident-
  // side key on IntercompanyTransfers (keyed by residentId) — a different
  // domain, and one more reason the payout keys carry their own root.
  const PAYOUT_SCREENS = [
    'pages/Payments.jsx', 'pages/StaffDetail.jsx', 'pages/PayoutRuns.jsx', 'pages/PayoutPreview.jsx',
    'components/payments/RecordPaymentDialog.jsx', 'components/payments/UnreconciledTab.jsx',
    'components/scheduling/PayoutPreviewPanel.jsx', 'components/payroll/PayoutRunDetail.jsx',
  ];

  it('no component or page writes a retired bare key', () => {
    const offenders = [];
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      for (const k of RETIRED) {
        if (text.includes(`"${k}"`) || text.includes(`'${k}'`)) offenders.push(`${rel(f)} → ${k}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('no payout screen keys the History reader by a bare string', () => {
    for (const f of PAYOUT_SCREENS) {
      expect(read(f), f).not.toMatch(/["']payment-history["']/);
    }
  });

  it('the two write functions are called only through the hooks', () => {
    for (const f of files) {
      if (rel(f) === 'hooks/usePayoutMutations.js') continue;
      const text = readFileSync(f, 'utf8');
      expect(text, rel(f)).not.toMatch(/\brecordContractorPayment\(/);
      expect(text, rel(f)).not.toMatch(/\bmarkPayoutRunPaid\(/);
    }
  });

  it('every reader of who is owed keys itself from payoutKeys', () => {
    const READERS = {
      'pages/Payments.jsx': ['payoutKeys.outstanding()', 'payoutKeys.history()', 'payoutKeys.unbackedPaid()'],
      'components/scheduling/PayoutPreviewPanel.jsx': ['payoutKeys.preview('],
      'components/payroll/PayoutRunDetail.jsx': ['payoutKeys.runs(', 'payoutKeys.runEntries(', 'payoutKeys.preview('],
      'components/payroll/PayoutRunList.jsx': ['payoutKeys.runs('],
      'pages/StaffDetail.jsx': ['payoutKeys.staffHistory(', 'payoutKeys.staff1099(', 'payoutKeys.staffTimecards('],
      'components/payments/UnreconciledTab.jsx': ['payoutKeys.unbackedPaid()'],
      'components/payments/RecordPaymentDialog.jsx': [
        'payoutKeys.outstandingForStaff(', 'payoutKeys.paymentsForPeriod(', 'payoutKeys.adjustments(',
        'payoutKeys.staffLoans(', 'payoutKeys.loanAttachments(',
      ],
      'components/payments/StaffLoansCard.jsx': ['payoutKeys.staffLoansDetail('],
      'pages/Loans.jsx': ['payoutKeys.loansOverview('],
    };
    for (const [f, needles] of Object.entries(READERS)) {
      const text = read(f);
      for (const n of needles) expect(text, `${f} should use ${n}`).toContain(n);
    }
  });

  it('the dialogs record through the hooks and lead the toast with what to expect', () => {
    const dialog = read('components/payments/RecordPaymentDialog.jsx');
    expect(dialog).toContain('useRecordContractorPayment()');
    expect(dialog).toContain('useMarkPayoutRunPaid()');
    expect(dialog).toContain('has been removed from this list.');
    expect(dialog).toContain('has been removed from the to-pay list.');
    const bulk = read('components/payroll/MarkPaidDialog.jsx');
    expect(bulk).toContain('useMarkPayoutRunPaid()');
    expect(bulk).toContain('have been removed from the to-pay list.');
    const csv = read('components/payments/ImportPaymentsCsvDialog.jsx');
    expect(csv).toContain('useRecordContractorPayment()');
  });

  it('the onRecorded handlers on the parents no longer keep their own key lists', () => {
    // A parent may clear its own UI state in onRecorded; it may not invalidate.
    // The regexp takes the handler body up to the closing of its arrow.
    const parents = [
      'pages/Payments.jsx', 'pages/StaffDetail.jsx', 'components/payments/UnreconciledTab.jsx',
      'components/scheduling/PayoutPreviewPanel.jsx', 'components/payroll/PayoutRunDetail.jsx',
    ];
    for (const f of parents) {
      const text = read(f);
      const handlers = text.match(/onRecorded=\{[\s\S]*?\}\}/g) || [];
      for (const h of handlers) expect(h, `${f}: ${h}`).not.toMatch(/invalidateQueries|refresh\(\)/);
      // Payments.jsx routes onRecorded through afterRecorded; pin that too.
      if (f === 'pages/Payments.jsx') {
        const after = text.match(/const afterRecorded = \(\) => \{[\s\S]*?\};/)[0];
        expect(after).not.toMatch(/invalidateQueries|refresh\(\)/);
      }
    }
  });
});
