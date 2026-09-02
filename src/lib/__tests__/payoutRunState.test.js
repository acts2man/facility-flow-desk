import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  PAYOUT_RUN_STATES,
  LEGACY_BATCH_STATUS,
  nextPayoutRunState,
  canTransition,
  isLegacyBatchStatus,
  isRunStarted,
  canRecordPayments,
  payoutRunStateLabel,
  payoutRunNextActionLabel,
  paymentMethodLabel,
  defaultMethodForEntry,
  isAwaitingPayment,
  splitEntriesForPayment,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
} from '../payoutRunState.js';

// ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
// A payout run that can skip a state is a run that can pay money nobody
// approved, or close a period nobody paid. The order draft → approved → paid →
// closed is the whole safety property, and it is asserted here on the copy the
// UI uses and — at the bottom — on the copy the DATABASE enforces, so the two
// cannot drift apart into a screen that offers a button the server will refuse.

const MIGRATION = fs.readFileSync(
  path.join(process.cwd(), 'supabase/migrations/20260902130300_payout_run_state_machine.sql'),
  'utf8',
);

describe('the payout-run state machine refuses to skip a state', () => {
  it('advances exactly one step at a time', () => {
    expect(nextPayoutRunState('draft')).toBe('approved');
    expect(nextPayoutRunState('approved')).toBe('paid');
    expect(nextPayoutRunState('paid')).toBe('closed');
  });

  it('has no successor for closed — it is terminal', () => {
    expect(nextPayoutRunState('closed')).toBeNull();
    expect(canTransition('closed', 'draft')).toBe(false);
    expect(canTransition('closed', 'paid')).toBe(false);
  });

  it('refuses every skip forward', () => {
    // The dangerous ones, named individually: a draft that jumps straight to
    // paid pays amounts nobody locked; a draft that jumps to closed settles a
    // period with no payment behind it.
    expect(canTransition('draft', 'paid')).toBe(false);
    expect(canTransition('draft', 'closed')).toBe(false);
    expect(canTransition('approved', 'closed')).toBe(false);
  });

  it('refuses every move backwards', () => {
    expect(canTransition('approved', 'draft')).toBe(false);
    expect(canTransition('paid', 'approved')).toBe(false);
    expect(canTransition('closed', 'paid')).toBe(false);
  });

  it('treats the legacy exported status as outside the machine entirely', () => {
    // 703 pre-2026-07-21 batches carry 'exported'. They predate payment
    // tracking; advancing or closing one would invent a history.
    expect(isLegacyBatchStatus(LEGACY_BATCH_STATUS)).toBe(true);
    expect(nextPayoutRunState(LEGACY_BATCH_STATUS)).toBeNull();
    expect(canTransition(LEGACY_BATCH_STATUS, 'paid')).toBe(false);
    expect(isRunStarted(LEGACY_BATCH_STATUS)).toBe(false);
  });

  it('treats "no run yet" as not started rather than as a state', () => {
    expect(isRunStarted(null)).toBe(false);
    expect(isRunStarted(undefined)).toBe(false);
    expect(nextPayoutRunState(null)).toBeNull();
    expect(payoutRunStateLabel(null)).toBe('Not started');
    expect(payoutRunNextActionLabel(null)).toBe('Build draft run');
  });

  it('offers exactly one next action per state, and none once closed', () => {
    expect(payoutRunNextActionLabel('draft')).toBe('Approve amounts');
    expect(payoutRunNextActionLabel('approved')).toBe('Record payments');
    expect(payoutRunNextActionLabel('paid')).toBe('Close period');
    expect(payoutRunNextActionLabel('closed')).toBeNull();
  });
});

describe('when payments may be recorded', () => {
  it('refuses a draft — the amounts are not locked yet', () => {
    expect(canRecordPayments('draft')).toBe(false);
  });

  it('allows an approved run', () => {
    expect(canRecordPayments('approved')).toBe(true);
  });

  it('still allows a run already at paid', () => {
    // A run is paid one worker (or one direct-deposit group) at a time. If
    // reaching 'paid' locked the run, the last worker could never be recorded.
    expect(canRecordPayments('paid')).toBe(true);
  });

  it('refuses a closed run and a legacy batch', () => {
    expect(canRecordPayments('closed')).toBe(false);
    expect(canRecordPayments(LEGACY_BATCH_STATUS)).toBe(false);
  });
});

describe('choosing who gets paid together', () => {
  const entry = (over) => ({
    entry_id: 'e1', staff_name: 'A', net_disbursement: 100,
    payment_status: 'pending', payment_method: null, default_method: null, ...over,
  });

  it('defaults a worker to their standing method, and prefers what is already recorded', () => {
    expect(defaultMethodForEntry(entry({ default_method: 'direct_deposit' }))).toBe('direct_deposit');
    // Overridden on this run: a direct-deposit worker handed a live check.
    expect(defaultMethodForEntry(entry({ default_method: 'direct_deposit', payment_method: 'live_check' })))
      .toBe('live_check');
    expect(defaultMethodForEntry(entry())).toBeNull();
  });

  it('groups direct deposit for the mark-all action and leaves everyone else individual', () => {
    const entries = [
      entry({ entry_id: 'dd1', default_method: 'direct_deposit' }),
      entry({ entry_id: 'dd2', default_method: 'direct_deposit' }),
      entry({ entry_id: 'chk', default_method: 'live_check' }),
    ];
    const { directDeposit, individual } = splitEntriesForPayment(entries);
    expect(directDeposit.map((e) => e.entry_id)).toEqual(['dd1', 'dd2']);
    // A live check carries its own number, so it is never swept into a group
    // that would share one reference.
    expect(individual.map((e) => e.entry_id)).toEqual(['chk']);
  });

  it('puts a worker with NO method on file in the individual group, never in the sweep', () => {
    // Guessing that "no method" means direct deposit is how somebody gets paid
    // by a method nobody chose — or missed entirely.
    const { directDeposit, individual } = splitEntriesForPayment([entry({ entry_id: 'x' })]);
    expect(directDeposit).toHaveLength(0);
    expect(individual.map((e) => e.entry_id)).toEqual(['x']);
  });

  it('offers only workers still awaiting payment', () => {
    const entries = [
      entry({ entry_id: 'unpaid', default_method: 'direct_deposit' }),
      entry({ entry_id: 'sent', default_method: 'direct_deposit', payment_status: 'sent' }),
      entry({ entry_id: 'void', default_method: 'direct_deposit', payment_status: 'voided' }),
    ];
    const { awaiting, directDeposit } = splitEntriesForPayment(entries);
    expect(awaiting.map((e) => e.entry_id)).toEqual(['unpaid']);
    expect(directDeposit.map((e) => e.entry_id)).toEqual(['unpaid']);
  });

  it('treats a missing payment_status as pending', () => {
    expect(isAwaitingPayment({})).toBe(true);
    expect(isAwaitingPayment({ payment_status: 'pending' })).toBe(true);
    expect(isAwaitingPayment({ payment_status: 'cleared' })).toBe(false);
  });
});

describe('the option lists match the database CHECK constraints exactly', () => {
  // A value the UI offers that the constraint rejects is a save that fails at
  // the last step, after the operator has typed a check number.
  it('offers exactly the five allowed payment methods', () => {
    expect(PAYMENT_METHODS.map((m) => m.value))
      .toEqual(['direct_deposit', 'live_check', 'cash', 'zelle', 'other']);
  });

  it('offers exactly the five allowed payment statuses', () => {
    expect(PAYMENT_STATUSES.map((s) => s.value))
      .toEqual(['pending', 'sent', 'cleared', 'returned', 'voided']);
  });

  it('labels a method without leaking the raw code', () => {
    expect(paymentMethodLabel('direct_deposit')).toBe('Direct Deposit');
    expect(paymentMethodLabel(null)).toBe('—');
  });
});

describe('the database holds the same machine, so the UI cannot offer what the server refuses', () => {
  it('declares the identical successor for every state', () => {
    // public.payout_run_next_state() is the enforcing copy; every payout_run_*
    // write consults it before it writes.
    expect(MIGRATION).toContain("WHEN 'draft'    THEN 'approved'");
    expect(MIGRATION).toContain("WHEN 'approved' THEN 'paid'");
    expect(MIGRATION).toContain("WHEN 'paid'     THEN 'closed'");
    for (const state of PAYOUT_RUN_STATES.slice(0, -1)) {
      expect(MIGRATION).toContain(`WHEN '${state}'`);
    }
  });

  it('never gives the legacy exported status a successor', () => {
    expect(MIGRATION).not.toMatch(/WHEN 'exported'\s+THEN/);
  });

  it('gates approve, mark-paid and close on that same function', () => {
    // Not on a hand-written status list that could drift from the declaration.
    expect(MIGRATION).toContain("public.payout_run_next_state(v_status) is distinct from 'approved'");
    expect(MIGRATION).toContain("public.payout_run_next_state(b.status) is distinct from 'paid'");
    expect(MIGRATION).toContain("public.payout_run_next_state(b.status) is distinct from 'closed'");
  });
});
