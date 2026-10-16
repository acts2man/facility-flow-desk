// ── Vendor 1099 year-to-date (Phase 5 of the transportation build) ──────────
// Totals are NEVER stored. They come from get_vendor_1099_ytd(year, vendor_ids)
// (supabase/migrations/20261016145527_transportation_phase5_1099_tracking.sql),
// which uses the same math as the year-end 1099 report. These helpers only
// shape those rows for the screen.
import { supabase } from "@/lib/supabaseClient";

// Mirror of public.form_1099_threshold(year): $600 through 2025, $2,000 from 2026.
export function form1099Threshold(year) {
  return Number(year) >= 2026 ? 2000 : 600;
}

export function yearOf(dateStr) {
  const y = Number(String(dateStr || "").slice(0, 4));
  return Number.isFinite(y) && y > 1900 ? y : null;
}

/** Rows from get_vendor_1099_ytd, keyed by vendor_id. Rejects on a 42501. */
export async function fetchVendor1099Ytd(year, vendorIds = null) {
  const { data, error } = await supabase.rpc("get_vendor_1099_ytd", {
    p_tax_year: year,
    p_vendor_ids: vendorIds && vendorIds.length ? vendorIds : null,
  });
  if (error) throw error;
  return Object.fromEntries((data || []).map((r) => [r.vendor_id, r]));
}

/** Vendor has a W-9: the "W-9 on file" box, or an uploaded W-9. Same rule as the database. */
export function vendorHasW9(vendor) {
  return vendor?.w9_on_file === true || String(vendor?.w9_url || "").trim() !== "";
}

/**
 * What a payment of `amount` does to a vendor's calendar-year total.
 * `row` is the vendor's get_vendor_1099_ytd row (or null when nothing has been
 * paid this year — then has_w9/is_1099 are unknown and treated as false/false).
 */
export function projectVendor1099(row, amount, year) {
  const threshold = row?.threshold != null ? Number(row.threshold) : form1099Threshold(year);
  const ytd = Number(row?.ytd_total || 0);
  const after = Math.round((ytd + Number(amount || 0)) * 100) / 100;
  const reportable = row?.form_1099_type !== "none";
  const hasW9 = row?.has_w9 === true;
  const reaches = reportable && after >= threshold;
  return {
    year,
    threshold,
    ytd,
    after,
    reaches,
    known: !!row,
    needsW9: reaches && !hasW9,
    willMarkRequired: reaches && row?.is_1099 !== true,
  };
}

/** Payee (vendor) names for the payout screen — the name the check is written to. */
export async function fetchPayeeNames(vendorIds) {
  if (!vendorIds?.length) return {};
  const { data, error } = await supabase.rpc("transport_payee_names", { p_vendor_ids: vendorIds });
  if (error) throw error;
  return Object.fromEntries((data || []).map((r) => [r.vendor_id, r.payee_name]));
}
