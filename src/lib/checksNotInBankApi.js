// Checks Not in Bank — the page's only database call. It reads; nothing here writes.
// public.checks_not_in_bank_report() is SECURITY INVOKER and refuses (42501) anyone who cannot already read bank
// data (can_use_billing_money_tables()).
import { supabase } from "@/lib/supabaseClient";

export async function fetchChecksNotInBank({ from, to, llcId = null, includeMatches = false }) {
  const { data, error } = await supabase.rpc("checks_not_in_bank_report", {
    p_from: from || null,
    p_to: to || null,
    p_llc: llcId || null,
    p_include_matches: !!includeMatches,
  });
  if (error) throw error;
  return data || [];
}
