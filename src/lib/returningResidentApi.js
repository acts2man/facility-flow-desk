// TKT-01067 — the ONLY call site for convert_lead_to_returning_resident.
//
// Two rules, both deliberate:
//   * Every real run is preceded by the function's own DRY RUN, so a refusal is raised before anything is written and
//     the person sees the database's own sentence rather than a Postgres code. Same pattern as mcLongTermTrackApi.
//   * No table is touched from the browser. The function does the linking and delegates reactivation to
//     reactivate_resident, so there is exactly one implementation of what reactivation means.
import { supabase } from "@/lib/supabaseClient";
import { explainReturningError } from "@/lib/returningResident";

function call(args) {
  return supabase.rpc("convert_lead_to_returning_resident", args);
}

/** Preview only. Writes nothing. Returns the function's JSON so the dialog can show what will happen. */
export async function previewReturningResidentConversion({ leadId, residentId, moveInDate, facilityId, bedId = null, profiles = [], moveInTime = null, notes = null }) {
  const { data, error } = await call({
    p_lead_id: leadId, p_resident_id: residentId, p_move_in_date: moveInDate, p_facility_id: facilityId,
    p_bed_id: bedId, p_profiles: profiles, p_move_in_time: moveInTime, p_notes: notes, p_dry_run: true,
  });
  if (error) throw new Error(explainReturningError(error));
  return data;
}

/** The real thing — only after its own dry run has come back clean. */
export async function convertReturningResident(input) {
  const preview = await previewReturningResidentConversion(input);
  const { leadId, residentId, moveInDate, facilityId, bedId = null, profiles = [], moveInTime = null, notes = null } = input;
  const { data, error } = await call({
    p_lead_id: leadId, p_resident_id: residentId, p_move_in_date: moveInDate, p_facility_id: facilityId,
    p_bed_id: bedId, p_profiles: profiles, p_move_in_time: moveInTime, p_notes: notes, p_dry_run: false,
  });
  if (error) throw new Error(explainReturningError(error));
  return { ...data, preview };
}
