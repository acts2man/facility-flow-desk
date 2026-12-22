// Calls for the Licensing & Ombudsman visits tab. Reads go through the same visit tables the Operations > Licensing tab
// uses; every write goes through the one database function facility_visit_save().
import { supabase } from "@/lib/supabaseClient";

const LIMIT = 500;

export async function listVisitsForHome(facilityId) {
  const { data: visits, error } = await supabase
    .from("facility_licensing_visit")
    .select("id, facility_id, visit_date, visit_type, visit_agency, cited, outcome, notes, lpa_name, leadership_notified_at")
    .eq("facility_id", facilityId)
    .order("visit_date", { ascending: false })
    .limit(LIMIT);
  if (error) throw error;
  if (!visits?.length) return [];
  const { data: cites, error: e2 } = await supabase
    .from("facility_licensing_deficiency")
    .select("id, visit_id, section_cited, regulation_title, deficiency_text, poc_text, poc_due_date, status, responsible_user_id, responsible_name, task_id, created_at")
    .in("visit_id", visits.map(v => v.id))
    .order("created_at", { ascending: true })
    .limit(LIMIT * 4);
  if (e2) throw e2;
  const by = new Map();
  for (const c of cites || []) {
    if (!by.has(c.visit_id)) by.set(c.visit_id, []);
    by.get(c.visit_id).push(c);
  }
  return visits.map(v => ({ ...v, deficiencies: by.get(v.id) || [] }));
}

export async function listResponsibleCandidates(facilityId) {
  const { data, error } = await supabase.rpc("facility_visit_responsible_candidates", { p_facility: facilityId });
  if (error) throw error;
  return data || [];
}

export async function saveVisit({ facilityId, visitId = null, visit, citations = [], remove = [] }) {
  const { data, error } = await supabase.rpc("facility_visit_save", {
    p_facility: facilityId,
    p_visit_id: visitId,
    p_visit: visit,
    p_citations: citations,
    p_remove: remove,
  });
  if (error) throw error;
  return data;
}
