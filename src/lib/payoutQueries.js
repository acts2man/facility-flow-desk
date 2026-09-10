// ============================================================================
// ONE ROOT for every React Query key that answers "who is still owed money, and
// what has already been paid" — so recording a payment invalidates all of them
// with a single prefix match, including screens that do not exist yet.
//
// ── THE DEFECT ──────────────────────────────────────────────────────────────
// 2026-09-08, Rupeni Nakauciri, Loving Legacy Senior Care, 08/22–09/04. A $960
// payment recorded at 18:53:09 settled all four of his timecards. His row did
// NOT clear the list he was recorded from, the operator read that as a failed
// save, and a second payment of $320 went in 29 seconds later. It settled zero
// timecards — there was nothing left to settle — and has since been voided by
// hand. Pene Rokovada showed the same thing on Payout Preview: the toast
// confirmed $260 recorded with the loan installment taken, and her $380 row
// stayed on screen.
//
// Every screen was invalidating the keys IT knew about from its own
// onRecorded handler — a hand-kept list per screen. A key that one handler
// forgot, or a query added after the handler was written, stayed stale, and a
// stale row that says "owed" is an invitation to pay twice.
//
// ── THE RULE ────────────────────────────────────────────────────────────────
//   • Every reader of who-is-owed / what-was-paid builds its key from
//     payoutKeys, below. Never a bare ["outstanding-payouts"]-style key in a
//     component: a key not under PAYOUT_ROOT is a key no payment can refresh.
//   • A successful record_contractor_payment or payout_run_mark_paid
//     invalidates PAYOUT_ROOT — invalidatePayoutQueries() — from the
//     mutation's onSuccess (src/hooks/usePayoutMutations.js). Not from a
//     dialog's close handler: a dialog can be closed without a save, and a save
//     can succeed while the dialog stays open.
//   • Nothing here lists individual keys to refresh. Prefix matching is the
//     whole point: a screen added next month is covered by using payoutKeys.
// ============================================================================

export const PAYOUT_ROOT = "payouts";

/**
 * Key builders. Each returns a fresh array whose first element is PAYOUT_ROOT.
 * Segments after the root are the query's own scope, so a partial key is a
 * legitimate prefix: payoutKeys.outstanding() matches
 * payoutKeys.outstandingForStaff(id) too.
 */
export const payoutKeys = Object.freeze({
  /** The prefix a payment invalidates. Everything below starts with it. */
  all: () => [PAYOUT_ROOT],

  // ── who is owed ───────────────────────────────────────────────────────────
  /** get_outstanding_payouts — Payments › Outstanding. */
  outstanding: () => [PAYOUT_ROOT, "outstanding"],
  /** get_outstanding_payouts scoped to one worker — the record dialog. */
  outstandingForStaff: (staffId) => [PAYOUT_ROOT, "outstanding", "staff", staffId],
  /** get_period_payout_preview — Payout Preview, and a run's draft table. */
  preview: (periodStart, periodEnd) => [PAYOUT_ROOT, "preview", periodStart, periodEnd],
  /** get_payout_runs — Payout Runs list, one period. */
  runs: (periodStart, periodEnd) => [PAYOUT_ROOT, "runs", periodStart, periodEnd],
  /** get_payout_run_entries — the workers on one run. */
  runEntries: (batchId) => [PAYOUT_ROOT, "run-entries", batchId],
  /** get_unbacked_paid_timecards — Payments › Unreconciled (paid days with no payment). */
  unbackedPaid: () => [PAYOUT_ROOT, "unbacked-paid"],
  /** staff_payroll_adjustment, unapplied — the dialog's adjustment picker. */
  adjustments: (staffId, llcId) => [PAYOUT_ROOT, "adjustments", staffId, llcId],
  /** get_period_loan_attachment — which installments fall due in a period. */
  loanAttachments: (periodStart, periodEnd) => [PAYOUT_ROOT, "loan-attachments", periodStart, periodEnd],
  /** staff_loan with installments — what is still owed BACK. A payment takes an installment. */
  staffLoans: (staffId) => [PAYOUT_ROOT, "staff-loans", staffId],
  /** get_staff_loans_detail — the Loans card on a staff profile. */
  staffLoansDetail: (staffId) => [PAYOUT_ROOT, "staff-loans-detail", staffId],
  /** get_loans_overview — the Loans page. Call with no args for the prefix. */
  loansOverview: (...scope) => [PAYOUT_ROOT, "loans-overview", ...scope],
  /** A worker's own timecards — status flips approved → paid on a payment. */
  staffTimecards: (staffId) => [PAYOUT_ROOT, "staff-timecards", staffId],

  // ── what has been paid ────────────────────────────────────────────────────
  /** get_contractor_payments, unscoped — Payments › History. */
  history: () => [PAYOUT_ROOT, "history"],
  /**
   * get_contractor_payments for one worker and period — the dialog's duplicate
   * warning (llcId given) and its any-company summary (llcId null).
   */
  paymentsForPeriod: ({ staffId, llcId = null, periodStart, periodEnd }) =>
    [PAYOUT_ROOT, "period-payments", staffId, llcId, periodStart, periodEnd],
  /** get_staff_payment_history — Payout History on a staff profile. */
  staffHistory: (staffId) => [PAYOUT_ROOT, "staff-history", staffId],
  /** get_staff_1099_totals — the per-year taxable chips on a staff profile. */
  staff1099: (staffId) => [PAYOUT_ROOT, "staff-1099", staffId],
});

/**
 * Refresh every screen that lists who is owed or what was paid. ONE call, by
 * prefix. Returns the QueryClient's promise, which resolves once the active
 * queries have refetched — await it before telling the operator a row is gone.
 */
export function invalidatePayoutQueries(queryClient) {
  return queryClient.invalidateQueries({ queryKey: payoutKeys.all() });
}

/**
 * Did this record_contractor_payment call WRITE anything?
 *
 * The RPC defaults to a dry run and reports a validation failure as
 * { ok: false, error } rather than throwing, so a resolved mutation is not a
 * recorded payment. Only a non-dry-run call that came back ok changed what any
 * list shows — and only that is worth a refetch of every payout screen.
 */
export function contractorPaymentWasRecorded(result, variables) {
  if (!variables || variables.dryRun !== false) return false;
  return result?.ok === true;
}
