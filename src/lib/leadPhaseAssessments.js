/**
 * Lead-phase assessments shown on the resident's Assessments tab (PURE).
 *
 * While someone is a lead, the Pre-Assessment (`pre_assessment`) and the Full
 * Assessment (`in_person_assessment`) are saved with resident_id = THE LEAD'S id.
 * At conversion the client re-points the Full Assessment to the new resident
 * (ConvertToResidentDialog, non-blocking), and the Pre-Assessment is never moved.
 * The tab therefore looks under BOTH ids. Nothing here writes.
 *
 * Only summary fields are shown. The full form (SSN, payee, legal history ...)
 * stays on the lead page, behind its own access.
 */

/** Pre-assessment yes/no flags, in the order the form shows them. */
export const PRE_FLAG_LABELS = [
  ["flag_wound_care", "Wound care"],
  ["flag_bedridden", "Bedridden"],
  ["flag_dementia", "Dementia"],
  ["flag_alzheimers", "Alzheimer's"],
  ["flag_aggressive", "Aggressive"],
  ["flag_medication_mgmt", "Medication management"],
  ["flag_oxygen", "Oxygen"],
  ["flag_catheter", "Catheter"],
  ["flag_hospice", "Hospice"],
  ["flag_dialysis", "Dialysis"],
  ["flag_two_person_transfer", "Two-person transfer"],
  ["flag_fall_risk", "Fall risk"],
  ["flag_wandering", "Wandering"],
  ["flag_sundowning", "Sundowning"],
  ["flag_insulin_dependent", "Insulin dependent"],
  ["flag_tube_feeding", "Tube feeding"],
];

export function preAssessmentFlags(pa) {
  if (!pa) return [];
  return PRE_FLAG_LABELS.filter(([k]) => pa[k] === true).map(([, label]) => label);
}

/** The lead this resident came from: source_lead_id first, else a lead pointing at the resident. */
export function sourceLeadId(resident, leadsPointingHere = []) {
  if (resident?.source_lead_id) return resident.source_lead_id;
  const sorted = [...(leadsPointingHere || [])].sort((a, b) =>
    String(b.updated_at || b.created_at || "").localeCompare(String(a.updated_at || a.created_at || "")));
  return sorted[0]?.id || null;
}

/** Newest first, de-duplicated by id (a row can come back under both ids). */
export function mergeById(...lists) {
  const map = new Map();
  for (const list of lists) for (const r of list || []) if (r?.id) map.set(r.id, r);
  return [...map.values()].sort((a, b) =>
    String(b.completed_at || b.assessment_date || b.created_at || "")
      .localeCompare(String(a.completed_at || a.assessment_date || a.created_at || "")));
}

/** The few Full Assessment fields the resident tab shows. */
export function fullAssessmentSummary(a) {
  if (!a) return null;
  return {
    date: a.assessment_date || a.completed_at || null,
    assessor: a.assessor_name || null,
    recommendation: a.recommendation || null,
    conditions: a.recommendation === "Conditional" ? a.conditions_required || null : null,
    notRecommendedReason: a.recommendation === "No" ? a.not_recommended_reason || null : null,
    notes: a.assessment_notes || null,
    diagnoses: a.current_diagnoses || null,
  };
}
