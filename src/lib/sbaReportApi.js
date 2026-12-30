/**
 * Residents missing an SBA: one read-only SECURITY DEFINER function (migration 20261231130000).
 * Resolves to { ok:true, data } or { ok:false, error } and never throws.
 */
import { supabase } from "@/lib/supabaseClient";

export async function getSbaMissingReport() {
  try {
    const { data, error } = await supabase.rpc("sba_missing_report", {});
    if (error) return { ok: false, error: error.message || "Request failed." };
    return { ok: true, data: data || [] };
  } catch (e) {
    return { ok: false, error: e?.message || "Request failed." };
  }
}
