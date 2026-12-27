/**
 * Overseer's narrow save for PCP / dentist / language fields (migration 20261227100000).
 * She cannot UPDATE the resident row (20261227063000), so her saves go through this one RPC, which writes only
 * the whitelisted columns for a resident in one of her own homes. Other roles keep writing the row directly.
 */
import { supabase } from "@/lib/supabaseClient";

export const OVERSEER_SAVE_GROUPS = ["pcp", "dentist", "language"];
// The database stamps these itself on a bypass; the browser never sends them.
const SERVER_STAMPED = ["pcp_override_by", "pcp_override_date", "pcp_override_resolved_at"];

export function isOverseerRole(functionalRole) {
  return functionalRole === "home_overseer";
}

export function stripServerStamped(updates) {
  const out = { ...updates };
  for (const k of SERVER_STAMPED) delete out[k];
  return out;
}

export async function overseerSaveResidentFields(residentId, group, fields) {
  const { data, error } = await supabase.rpc("overseer_resident_fields_save", {
    p_resident: residentId, p_group: group, p_fields: stripServerStamped(fields),
  });
  if (error) throw error;
  return data;
}
