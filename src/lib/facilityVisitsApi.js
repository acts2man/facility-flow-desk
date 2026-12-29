// Calls for the Licensing & Ombudsman visits tab. Reads go through the same visit tables the Operations > Licensing tab
// uses; every write goes through the one database function facility_visit_save().
import { supabase } from "@/lib/supabaseClient";
import { buildStoragePath, FACILITY_DOCUMENTS_BUCKET } from "@/lib/facilityDocumentsData";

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
    // "*" so the screen keeps working whether or not responsible_staff_id (migration 20261230104500) is live yet.
    .select("*")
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

/** The home's licensee(s), administrator(s) and caregivers listed as staff: the "who was on site" pick list. */
export async function listOnsiteCandidates(facilityId) {
  const { data, error } = await supabase.rpc("facility_visit_onsite_candidates", { p_facility: facilityId });
  if (error) throw error;
  return data || [];
}

/** Who was recorded as on site for one visit. */
export async function listVisitOnsite(visitId) {
  const { data, error } = await supabase.rpc("facility_visit_onsite_list", { p_visit: visitId });
  if (error) throw error;
  return data || [];
}

/** Replace the visit's on-site list (staff ids). Returns how many are saved. */
export async function setVisitOnsite(visitId, staffIds) {
  const { data, error } = await supabase.rpc("facility_visit_set_onsite", { p_visit: visitId, p_staff: staffIds });
  if (error) throw error;
  return data;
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

/**
 * Photos and documents picked on the visit form (owner request 2026-12-29). Each file is uploaded to
 * <home>/licensing_visit/ in the private facility-documents bucket, then recorded on the visit by
 * facility_visit_attach_document(), which an Administrator Overseer may call for her own homes.
 * Returns { added, failed: [{ name, message }] }; one bad file never stops the others.
 */
export async function attachVisitFiles({ facilityId, visitId, files }) {
  const out = { added: 0, failed: [] };
  for (const file of Array.from(files || [])) {
    try {
      const path = buildStoragePath(facilityId, "licensing_visit", file.name || "photo.jpg");
      const { error: upErr } = await supabase.storage.from(FACILITY_DOCUMENTS_BUCKET)
        .upload(path, file, { upsert: false, contentType: file.type || "application/octet-stream" });
      if (upErr) throw upErr;
      const { error } = await supabase.rpc("facility_visit_attach_document", {
        p_visit: visitId, p_storage_path: path, p_file_name: file.name || "photo.jpg",
        p_mime_type: file.type || null, p_file_size: Number.isFinite(file.size) ? file.size : null, p_document_type: null,
      });
      if (error) throw error;
      out.added += 1;
    } catch (e) {
      out.failed.push({ name: file.name || "file", message: e?.message || String(e) });
    }
  }
  return out;
}
