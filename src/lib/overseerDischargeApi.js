// The Administrator Overseer's discharge (migration 20270103181700). She cannot call discharge_resident() herself
// (it writes resident and billing rows as the caller, which row security refuses her). overseer_discharge_resident()
// checks her and the resident (her homes only), then runs the same discharge the office runs.
import { supabase } from "@/lib/supabaseClient";

export async function overseerDischargeResident({ residentId, date, type, reason, moveOutDocumentId = null }) {
  const { data, error } = await supabase.rpc("overseer_discharge_resident", {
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
