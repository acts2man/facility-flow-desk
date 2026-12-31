/** POC training on a licensing / ombudsman visit (migration 20261230143500). Functions only; no table is touched. */
import { supabase } from "@/lib/supabaseClient";

async function rpc(name, args) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new Error(error.message || "Request failed.");
  return data;
}
export const getVisitPoc = (visitId) => rpc("facility_visit_poc_get", { p_visit: visitId });
/** required: true | false | null (null clears the answer). */
export const setVisitPoc = (visitId, required) => rpc("facility_visit_poc_set", { p_visit: visitId, p_required: required });
export const completeVisitPoc = (a) =>
  rpc("facility_visit_poc_complete", {
    p_visit: a.visitId, p_staff: a.staffId, p_date: a.date, p_hours: Number(a.hours), p_trainer: a.trainer, p_notes: a.notes || null,
  });
