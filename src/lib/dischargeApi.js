// The one way the screens discharge a resident (owner decision 2026-12-31, migration 20270103194100).
// discharge_resident_with_rules() checks who is asking (office seats that may change resident records, or an
// Administrator Overseer for her own homes), checks the reason, note, date and the signed move-out form, then runs
// the same discharge_resident() for everyone and writes the billing log in the same transaction.
import { supabase } from "@/lib/supabaseClient";

export async function dischargeResidentWithRules({ residentId, date, type, reason, moveOutDocumentId = null }) {
  const { data, error } = await supabase.rpc("discharge_resident_with_rules", {
    p_resident_id: residentId,
    p_discharge_date: date,
    p_discharge_type: type,
    p_reason: String(reason ?? "").trim(),
    p_move_out_document_id: moveOutDocumentId || null,
  });
  if (error) throw new Error(error.message);
  if (!data?.success) throw new Error(data?.reason || "The discharge did not go through.");
  return data;
}
