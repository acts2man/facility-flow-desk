import { useMutation, useQueryClient } from "@tanstack/react-query";
import { recordContractorPayment } from "@/lib/paymentsData";
import { markPayoutRunPaid } from "@/lib/payoutRunsData";
import { invalidatePayoutQueries, contractorPaymentWasRecorded } from "@/lib/payoutQueries";

/**
 * The two payment-recording writes, as mutations whose onSuccess refreshes
 * EVERY screen that lists who is owed — by prefix (src/lib/payoutQueries.js),
 * not by a list of keys a parent component remembers to pass.
 *
 * WHY HERE AND NOT IN THE DIALOG'S CLOSE HANDLER OR THE PARENT'S onRecorded:
 * the parent handlers were how Rupeni Nakauciri got paid twice on 2026-09-08 —
 * each screen invalidated the keys it knew about, the row it was opened from
 * stayed on screen, and the operator recorded the payment again. A dialog can
 * be closed without a save, and a save can succeed while the dialog stays
 * open; the only moment that is certainly "money moved" is the mutation
 * resolving. Every caller — the Outstanding tab, Payout Preview, a payout run,
 * a staff profile, the CSV import — goes through these hooks, so no caller can
 * forget.
 *
 * The onSuccess handlers RETURN the invalidation promise, so mutateAsync()
 * resolves only after the active queries have refetched. The toast that says
 * "{worker} has been removed from this list" fires after the list has changed,
 * not before.
 */

/**
 * record_contractor_payment. Called twice per save by the dialog — dryRun true
 * to render the confirm step, dryRun false to write. Only the write, and only
 * an ok: true one, refreshes the screens: a dry run changed nothing, and the
 * RPC reports a validation failure as { ok: false } rather than throwing.
 */
export function useRecordContractorPayment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: recordContractorPayment,
    onSuccess: (result, variables) => {
      if (!contractorPaymentWasRecorded(result, variables)) return undefined;
      return invalidatePayoutQueries(qc);
    },
  });
}

/**
 * payout_run_mark_paid — one worker or the whole direct-deposit group on an
 * approved run. It throws on refusal, so a resolved call is a recorded payment.
 */
export function useMarkPayoutRunPaid() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: markPayoutRunPaid,
    onSuccess: () => invalidatePayoutQueries(qc),
  });
}
