import { supabase } from "@/lib/supabaseClient";

// The only calls for the cash-on-account refund (TKT-01057). Both are SECURITY DEFINER functions gated on
// has_finance_access(); nothing here writes a table directly.

export async function canRefundCashOnAccount() {
  const { data, error } = await supabase.rpc("can_refund_cash_on_account");
  if (error) return false;
  return data === true;
}

export async function refundCashOnAccount({ residentId, llcId, amount, bankAccountId, checkNumber, checkDate, method, note, dryRun = true }) {
  const { data, error } = await supabase.rpc("refund_cash_on_account", {
    p_resident_id: residentId,
    p_llc_id: llcId,
    p_amount: Number(amount),
    p_bank_account_id: bankAccountId,
    p_check_number: String(checkNumber || "").trim(),
    p_check_date: checkDate || null,
    p_method: method,
    p_note: note?.trim() || null,
    p_dry_run: dryRun,
  });
  if (error) throw new Error(error.message || "The refund could not be saved.");
  return data;
}
