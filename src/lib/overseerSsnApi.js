// The overseer's way to add a resident's SSN on the Insurance tab (TKT-01083, migration 20270103060500).
// She cannot write insurance_policy directly (row security), and she never sees the full number: the database function
// overseer_add_resident_ssn() saves it only on a policy that has none, for a resident in her homes, and returns the
// last four only. No PIN is involved and nothing here can read the number back.
import { supabase } from "@/lib/supabaseClient";
import { ssnDigits } from "@/lib/overseerResident";

export async function overseerAddResidentSsn(policyId, ssn) {
  const { data, error } = await supabase.rpc("overseer_add_resident_ssn", {
    p_policy_id: policyId,
    p_ssn: ssnDigits(ssn),
  });
  if (error) throw error;
  if (!data || data.success !== true) {
    if (data?.error === "already_set") throw new Error("This policy already has an SSN saved. Only the last four can be shown.");
    throw new Error(data?.error || "The SSN was not saved.");
  }
  return data.last4;
}
