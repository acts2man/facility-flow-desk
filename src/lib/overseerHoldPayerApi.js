// Payer facts for the shared Place on Hold dialog, for an Administrator Overseer only (she cannot read billing_profile or payer_alias).
// Two read-only database functions; no dollar amount is returned. See supabase/migrations/20261204013100_overseer_hold_payer_reads.sql.
import { supabase } from "@/lib/supabaseClient";

export async function fetchOverseerPayerProfiles(residentId) {
  const { data, error } = await supabase.rpc("overseer_resident_payer_profiles", { p_resident: residentId });
  if (error) throw error;
  return data || [];
}

export async function fetchOverseerPayerAliases() {
  const { data, error } = await supabase.rpc("overseer_payer_aliases");
  if (error) throw error;
  return data || [];
}
