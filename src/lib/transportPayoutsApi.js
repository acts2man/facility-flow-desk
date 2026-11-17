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
