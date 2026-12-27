// "Returned deposit" on Expense Coding: the bank's returned-item debit (DEPOSITED ITEM RETURNED / RETN UNPAID)
// recorded in one step. The rules live in public.bank_record_returned_item() (migration 20261227083700); this file
// holds the pure screen rules and the two database calls.
import { supabase } from "@/lib/supabaseClient";
import { isDepositTransaction } from "@/lib/financeUtils";

// The category the database codes both lines to.
export const RETURNED_ITEM_CATEGORY_CODE = "985";

// Bank wording for a returned deposited item. "Return" alone is too loose ("tax return"), so it needs a
// returned-item word next to it.
const RETURN_WORDING = /\b(RETN|DEPOSITED ITEM RETURN(ED)?|RETURNED (ITEM|CHECK|DEPOSIT)|RETURN(ED)? ITEM|ITEM RETURNED|NSF|CHARGEBACK|UNPAID ITEM)\b/i;

/** True when a bank line reads like a returned deposited item (money out). */
export function looksLikeReturnedItem(t) {
  if (!t || isDepositTransaction(t)) return false;
  return RETURN_WORDING.test(String(t.description || ""));
}

/** Payments in a candidate deposit the user can tick (not voided, not yet returned), pre-ticked when they add up to the return. */
export function defaultPaymentPick(candidate, returnAmount) {
  const live = (candidate?.payments || []).filter((p) => !p.voided || p.already_returned);
  const open = live.filter((p) => !p.already_returned);
  const amt = Number(returnAmount || 0);
  const sum = (ps) => ps.reduce((s, p) => s + Number(p.amount || 0), 0);
  const exact = open.filter((p) => Math.abs(Number(p.amount || 0) - amt) < 0.005);
  if (exact.length === 1) return [exact[0].payment_id];
  if (open.length && Math.abs(sum(open) - amt) < 0.005) return open.map((p) => p.payment_id);
  const returned = live.filter((p) => p.already_returned);
  if (returned.length && Math.abs(sum(returned) - amt) < 0.005) return returned.map((p) => p.payment_id);
  return [];
}

export async function fetchReturnedItemCandidates(returnTxnId) {
  const { data, error } = await supabase.rpc("bank_returned_item_candidates", { p_return_txn: returnTxnId });
  if (error) throw new Error(error.message || "Could not load the deposits for this returned item.");
  return data;
}

export async function recordReturnedItem({
  returnTxnId, depositTxnId, paymentIds, returnDate, reasonCode, note,
  chargeFee, queueResend, recodeDeposit, facilityId, dryRun = true,
}) {
  const { data, error } = await supabase.rpc("bank_record_returned_item", {
    p_return_txn: returnTxnId,
    p_deposit_txn: depositTxnId,
    p_payment_ids: paymentIds || [],
    p_return_date: returnDate,
    p_reason_code: reasonCode,
    p_note: note?.trim() || null,
    p_charge_fee: !!chargeFee,
    p_queue_resend: !!queueResend,
    p_recode_deposit: recodeDeposit !== false,
    p_facility_id: facilityId || null,
    p_dry_run: dryRun,
  });
  if (error) throw new Error(error.message || "The returned item could not be recorded.");
  return data;
}
