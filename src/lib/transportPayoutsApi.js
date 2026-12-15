// The one read the Transportation Payouts page needs to find each ride's PAYING company:
// each driver's staff link and paying-company override (staff.payout_llc_override).
//
// It goes through public.transport_driver_pay_info() (SECURITY DEFINER, migration
// 20261117002022), NOT the vendor / staff tables: vendor is finance-only, while payouts
// are open to app manager / executive director / office manager, so a direct read
// silently returned nothing for payout users without finance access.
//
// This read does NOT fail quietly. A real failure throws, and the page shows a visible
// warning and holds Record Payment until it loads. The one expected "failure" is the
// function not existing yet (the migration is not live): that returns { live: false }
// and the page groups by each ride's own company, exactly as it did before.
import { supabase } from "@/lib/supabaseClient";

/** True when the error means "that database function does not exist (yet)". */
export function isMissingFunctionError(error) {
  const text = `${error?.code || ""} ${error?.message || ""}`;
  return /PGRST202|42883|Could not find the function|does not exist/i.test(text);
}

/**
 * @param {string[]} vendorIds
 * @returns {Promise<{ live: boolean, staffByVendor: Record<string,string>,
 *                     overrides: Array<{ id: string, payout_llc_override: string }> }>}
 *   `overrides` is shaped for overrideMap() (id = staff id).
 * @throws on any error other than the function not existing
 */
export async function fetchDriverPayInfo(vendorIds) {
  if (!vendorIds?.length) return { live: true, staffByVendor: {}, overrides: [] };
  const { data, error } = await supabase.rpc("transport_driver_pay_info", { p_vendor_ids: vendorIds });
  if (error) {
    if (isMissingFunctionError(error)) return { live: false, staffByVendor: {}, overrides: [] };
    throw new Error(error.message || "The drivers' paying-company settings could not be loaded.");
  }
  const rows = data || [];
  return {
    live: true,
    staffByVendor: Object.fromEntries(rows.filter((r) => r.staff_id).map((r) => [r.vendor_id, r.staff_id])),
    overrides: rows.filter((r) => r.staff_id && r.payout_llc_override).map((r) => ({ id: r.staff_id, payout_llc_override: r.payout_llc_override })),
  };
}

/**
 * The "Paid" tab's history: every transportation payout, newest first, from
 * public.transport_payout_history() (migration 20261117190500). READ ONLY.
 * It is a SECURITY DEFINER function because contractor_payment and vendor are
 * finance-only while this page is open to app manager / executive director /
 * office manager.
 *
 * @returns {Promise<{ live: boolean, payouts: Array<{
 *   payout_id: string, pay_date: string, status: 'recorded'|'voided', payee_name: string,
 *   paying_llc_id: string, paying_llc_name: string, method: string, reference: string|null,
 *   net_amount: number, ride_list_recorded: boolean, ride_count: number,
 *   rides: Array<{ ride_id, appointment_date, resident_name, cost_llc_id, cost_llc_name, amount }> }> }>}
 *   `live` is false only when the function does not exist yet (migration not live).
 * @throws on any other failure, so the tab can say so out loud
 */
export async function fetchTransportPayoutHistory(limit = 300) {
  const { data, error } = await supabase.rpc("transport_payout_history", { p_limit: limit });
  if (error) {
    if (isMissingFunctionError(error)) return { live: false, payouts: [] };
    throw new Error(error.message || "The paid transportation payouts could not be loaded.");
  }
  return {
    live: true,
    payouts: (data || []).map((r) => ({
      ...r,
      net_amount: Number(r.net_amount || 0),
      ride_count: Number(r.ride_count || 0),
      ride_list_recorded: r.ride_list_recorded === true,
      rides: Array.isArray(r.rides) ? r.rides.map((x) => ({ ...x, amount: Number(x.amount || 0) })) : [],
    })),
  };
}

/**
 * Correct a recorded transportation payout's driver pay (correct_transport_payout).
 * rideAmounts: { [ride_id]: number } for the rides whose pay changes. Dry run by default;
 * the database checks everything again on the real run. Returns the function's JSON
 * ({ ok, error?, before_total, after_total, difference, rides }); throws on a call failure.
 */
export async function correctTransportPayout(paymentId, rideAmounts, reason, dryRun = true) {
  const { data, error } = await supabase.rpc("correct_transport_payout", {
    p_payment_id: paymentId,
    p_ride_pay: rideAmounts,
    p_reason: reason,
    p_dry_run: dryRun,
  });
  if (error) throw new Error(error.message || "The correction could not be saved.");
  return data;
}
