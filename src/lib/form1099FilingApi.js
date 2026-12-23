// The only two calls the 1099 Filing screen makes. Both are SECURITY DEFINER
// functions (migration 20261224210000_form_1099_filing.sql): no table is read
// or written directly from the browser.
import { supabase } from "@/lib/supabaseClient";

/** Rows for every paying company in a tax year. TIN last 4 only. 42501 outside finance. */
export async function fetchForm1099FilingRows(year) {
  const { data, error } = await supabase.rpc("form_1099_filing_rows", { p_tax_year: Number(year) });
  if (error) throw error;
  return data || [];
}

/**
 * Full recipient TINs for ONE company, behind the 6-digit PIN. Returns
 * { rows, skipped } or { error }. Every number returned is logged in the
 * database (ssn_access_log, action iris_1099_export).
 */
export async function fetchIrisExportTins({ pin, year, llcId }) {
  const { data, error } = await supabase.rpc("form_1099_iris_export", {
    p_pin: String(pin || ""),
    p_tax_year: Number(year),
    p_llc_id: llcId,
  });
  if (error) throw error;
  return data || {};
}

export const PIN_ERROR_TEXT = {
  not_authorized: "Your role cannot export full tax ID numbers.",
  PIN_NOT_SET: "Set your 6-digit PIN first (the same PIN that reveals SSNs).",
  INVALID_PIN: "That PIN is not right.",
  LOCKED: "Too many wrong tries. The PIN is locked for 15 minutes.",
  key_unavailable: "The tax ID key could not be read. Nothing was exported.",
  company_and_year_required: "Pick a company and a year.",
  company_unknown: "These payments carry no company on file, so no 1099 can be filed under it. Nothing was exported.",
  threshold_not_set: "No 1099 reporting floor is set for this year yet. Nothing was exported.",
};
