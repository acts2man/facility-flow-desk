// Office calls for tax info links. Every one is a SECURITY DEFINER function
// (migration 20261231124500_tax_info_request_links.sql) gated on an active
// login with finance access; applying a held submission also needs the SSN
// seat and the 6-digit PIN. No table is read or written from the browser.
import { supabase } from "@/lib/supabaseClient";

export async function fetchTaxInfoMissing(year) {
  const { data, error } = await supabase.rpc("tax_info_missing_list", { p_tax_year: Number(year) });
  if (error) throw error;
  return data || [];
}

/** Makes a new link (replacing any open one). The token comes back once. */
export async function createTaxInfoLink(vendorId) {
  const { data, error } = await supabase.rpc("tax_info_request_create", { p_vendor_id: vendorId, p_dry_run: false });
  if (error) throw error;
  return data;
}

export async function revokeTaxInfoLink(requestId) {
  const { data, error } = await supabase.rpc("tax_info_request_revoke", { p_request_id: requestId });
  if (error) throw error;
  return data;
}

export async function fetchTaxInfoReviews() {
  const { data, error } = await supabase.rpc("tax_info_review_list");
  if (error) throw error;
  return data || [];
}

export async function decideTaxInfoReview({ submissionId, apply, pin, note }) {
  const { data, error } = await supabase.rpc("tax_info_review_decide", {
    p_submission_id: submissionId,
    p_apply: !!apply,
    p_pin: String(pin || ""),
    p_note: note || null,
  });
  if (error) throw error;
  return data || {};
}
