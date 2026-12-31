// The only calls the Check Register screen makes for labor (payout) checks.
import { supabase } from "@/lib/supabaseClient";
import { safeLaborCheckResult } from "@/lib/laborCheck";

export async function fetchLaborCheckPeriods() {
  const { data, error } = await supabase.rpc("labor_check_periods");
  if (error) throw new Error(error.message);
  return data || [];
}

export async function recordLaborCheck({ vendorId, bankAccountId, checkNumber, checkDate, amount, periodStart, periodEnd, dryRun = true }) {
  const { data, error } = await supabase.rpc("record_labor_check", {
    p_vendor_id: vendorId,
    p_bank_account_id: bankAccountId,
    p_check_number: checkNumber,
    p_check_date: checkDate,
    p_amount: amount,
    p_period_start: periodStart,
    p_period_end: periodEnd,
    p_dry_run: dryRun,
  });
  if (error) return { ok: false, error: error.message };
  return safeLaborCheckResult(data);
}
