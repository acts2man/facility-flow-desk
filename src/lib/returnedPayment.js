// "Payment returned" (TKT-01068). The rules live in public.record_returned_payment(); this file holds the reason list
// the dialog offers (it must match the function's CHECK) and the one database call.
import { supabase } from "@/lib/supabaseClient";

export const RETURN_REASONS = [
  { value: "nsf", label: "NSF / insufficient funds" },
  { value: "stopped_payment", label: "Payer stopped payment" },
  { value: "account_closed", label: "Account closed" },
  { value: "chargeback", label: "Chargeback" },
  { value: "other", label: "Other" },
];

// The fee the database charges (returned_check_fee_default()); shown on the button label only.
export const RETURNED_CHECK_FEE = 35;

export async function recordReturnedPayment({ paymentId, returnDate, reasonCode, note, chargeFee, queueResend, dryRun = true }) {
  const { data, error } = await supabase.rpc("record_returned_payment", {
    p_payment_id: paymentId,
    p_return_date: returnDate,
    p_reason_code: reasonCode,
    p_note: note?.trim() || null,
    p_charge_fee: !!chargeFee,
    p_queue_resend: !!queueResend,
    p_dry_run: dryRun,
  });
  if (error) throw new Error(error.message || "The returned payment could not be recorded.");
  return data;
}
