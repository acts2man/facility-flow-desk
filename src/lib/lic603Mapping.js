// LIC 603 (Preplacement Appraisal) auto-fill mapping.
//
// Pure data layer for the LIC 603 generator: given a resident (or a
// pre-conversion lead) id, gather the structured assessment data we already
// captured and shape it EXACTLY like the generator's form-state object so the
// component can spread it into state and let staff complete the gaps.
//
// Assessment keying is the tricky part. During the lead phase every assessment
// row is written with resident_id = LEAD.id. On conversion
// (ConvertToResidentDialog) ONLY InPersonAssessment rows are re-pointed to the
// new Resident.id — PreAssessment and MedicalAssessment stay keyed to the lead
// id. So a converted resident's data is split across two ids. buildLic603Prefill
// resolves each table independently: it tries the resident id first, then falls
// back to the originating lead id (lead.converted_resident_id === residentId),
// so it works for BOTH a pre-conversion lead id and a converted resident id.
//
// The module is intentionally pure (ids in -> {values, filledKeys} out) so other
// state-form generators can reuse the same resolve-key-then-map pattern.

import { base44 } from "@/api/base44Client";

// Completed-years age from a date string (date column 'YYYY-MM-DD' or ISO).
// Mirrors computeAge() in InPersonAssessmentForm so ages line up across screens.
export function computeAge(dob) {
  if (!dob) return null;
  const raw = String(dob);
  const d = new Date(raw.length <= 10 ? `${raw}T00:00:00` : raw);
  if (isNaN(d)) return null;
  const now = new Date();
  let age = now.getFullYear() - d.getFullYear();
  const m = now.getMonth() - d.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < d.getDate())) age -= 1;
  return age;
}

// A value counts as "present" when it is a non-empty, non-null answer.
const has = (v) => v !== undefined && v !== null && String(v).trim() !== "";

// Join labelled parts into a multi-line block, dropping any with no value.
function block(parts) {
  return parts
    .filter(([, v]) => has(v))
    .map(([label, v]) => (label ? `${label}: ${v}` : String(v)))
    .join("\n");
}

// ADL/answer helpers — return true / false / null (null = unknown, so the field
// stays a review gap instead of being fabricated as a "No").
const NEEDS_HELP = new Set(["Needs assistance", "Fully dependent"]);
function adlNeedsHelp(v) {
  if (!has(v)) return null;
  if (NEEDS_HELP.has(v)) return true;
  if (v === "Independent") return false;
  return null;
}
function continenceNeedsHelp(v) {
  if (!has(v)) return null;
  if (v === "Occasionally incontinent" || v === "Incontinent") return true;
  if (v === "Continent") return false;
  return null;
}
// "Yes"/"No" string toggles from the assessment forms.
function yesNo(v) {
  if (v === "Yes" || v === true) return true;
  if (v === "No" || v === false) return false;
  return null;
}

// Pick the most relevant row from a set: prefer status === "complete", then the
// most recently completed/created.
function pickLatest(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const scored = [...rows].sort((a, b) => {
    const ac = a?.status === "complete" ? 1 : 0;
    const bc = b?.status === "complete" ? 1 : 0;
    if (ac !== bc) return bc - ac;
    const at = new Date(a?.completed_at || a?.created_date || a?.created_at || 0).getTime();
    const bt = new Date(b?.completed_at || b?.created_date || b?.created_at || 0).getTime();
    return bt - at;
  });
  return scored[0] || null;
}

// Read the latest row for an entity across a list of candidate ids, returning
// the first id that yields any rows. Defensive: a table read failing (e.g. not
// migrated) must not abort the whole prefill.
async function latestForEntity(entityName, candidateIds) {
  for (const id of candidateIds) {
    if (!id) continue;
    try {
      const rows = await base44.entities[entityName].filter({ resident_id: id });
      const latest = pickLatest(rows);
      if (latest) return latest;
    } catch (err) {
      console.warn(`[lic603Mapping] ${entityName} read failed for ${id}:`, err?.message || err);
    }
  }
  return null;
}

// Bed-status radio value derived from bedridden flag + ambulatory status.
function deriveBedStatus(preflag, ambulatory) {
  const bedridden = preflag === true || ambulatory === "Bedridden";
  if (bedridden) return "in_bed_most_time";
  if (has(ambulatory)) return "out_of_bed_all_day";
  return null; // unknown -> leave for staff to select
}

// Ambulatory radio value from the in-person ambulatory_status chip.
function deriveAmbulatory(ambulatory) {
  if (ambulatory === "Independent" || ambulatory === "With assistance") return "ambulatory";
  if (ambulatory === "Non-ambulatory" || ambulatory === "Bedridden") return "nonambulatory";
  return null;
}

// TB result -> 603's Positive/Negative radio. "Pending"/unknown stays empty.
function deriveTbResult(v) {
  if (v === "Positive" || v === "Negative") return v;
  return null;
}

/**
 * Build a LIC 603 prefill object for a resident (or pre-conversion lead) id.
 *
 * @param {string} residentId
 * @returns {Promise<{ values: object, filledKeys: string[], source: object }>}
 *   - values:     partial form-state keyed exactly like the generator's `f`.
 *                 Only keys we could populate are included; unmapped 603 fields
 *                 (vision/hearing, TB family history & exposure, evacuation
 *                 booleans, mobility-device checkboxes) are intentionally absent.
 *   - filledKeys: the keys in `values` that received a real (non-empty) answer,
 *                 so the UI can flag remaining required gaps.
 *   - source:     { residentId, leadId, hasPre, hasInPerson, hasMedical } for
 *                 display/debugging.
 */
export async function buildLic603Prefill(residentId) {
  if (!residentId) throw new Error("buildLic603Prefill: residentId is required");

  // Resolve the person record. residentId may be a real Resident id OR a lead
  // id (the picker can surface pre-conversion leads).
  let resident = null;
  try {
    resident = await base44.entities.Resident.get(residentId);
  } catch (err) {
    console.warn("[lic603Mapping] Resident.get failed:", err?.message || err);
  }

  // Find the originating lead: either the lead this resident converted from, or
  // (when residentId is itself a lead id) the lead record directly.
  let lead = null;
  try {
    const byConversion = await base44.entities.Lead.filter({ converted_resident_id: residentId });
    lead = byConversion?.[0] || null;
  } catch (err) {
    console.warn("[lic603Mapping] Lead conversion lookup failed:", err?.message || err);
  }
  if (!lead && !resident) {
    try {
      lead = await base44.entities.Lead.get(residentId);
    } catch (err) {
      console.warn("[lic603Mapping] Lead.get failed:", err?.message || err);
    }
  }

  const person = resident || lead || {};
  const leadId = lead?.id || (resident ? null : residentId);
  // Candidate ids to probe per table (resident id first, then the lead id).
  const candidates = [residentId, leadId].filter((v, i, a) => v && a.indexOf(v) === i);

  const [pre, inPerson, medical] = await Promise.all([
    latestForEntity("PreAssessment", candidates),
    latestForEntity("InPersonAssessment", candidates),
    latestForEntity("MedicalAssessment", candidates),
  ]);

  const p = pre || {};
  const ip = inPerson || {};
  const md = medical || {};

  const values = {};
  const filledKeys = [];
  // Set a form key and record whether it landed a real value.
  const put = (key, value, { real = has(value) } = {}) => {
    values[key] = value;
    if (real) filledKeys.push(key);
  };

  // ── Header ────────────────────────────────────────────────────────────────
  const name = [person.first_name, person.last_name].filter(Boolean).join(" ").trim();
  put("applicant_name", name);
  const dob = resident?.date_of_birth || lead?.date_of_birth;
  const age = computeAge(dob);
  put("age", age != null ? String(age) : "");

  // ── Health condition (dx + diet) ────────────────────────────────────────────
  const primaryDx = ip.current_diagnoses || md.primary_diagnosis || p.primary_diagnosis;
  const healthCondition = block([
    ["Diagnoses", primaryDx],
    ["Diet", ip.diet_type],
    ["Dietary preferences", ip.dietary_preferences || p.dietary_needs],
    ["Food allergies", ip.food_allergies || ip.medical_allergies || p.allergies],
  ]);
  put("health_condition", healthCondition);

  // ── Mental condition ────────────────────────────────────────────────────────
  const orientation = ["orientation_person", "orientation_place", "orientation_time"]
    .map((k) => (has(ip[k]) ? `${k.replace("orientation_", "")}: ${ip[k]}` : null))
    .filter(Boolean)
    .join(", ");
  const mentalCondition = block([
    ["Cognitive status", ip.cognitive_status],
    ["Short-term memory", ip.short_term_memory],
    ["Orientation", orientation],
    ["Emotional status", ip.emotional_status],
  ]);
  put("mental_condition", mentalCondition);

  // ── Health history (meds, hospitalizations, surgeries) ──────────────────────
  const healthHistory = block([
    ["Medications", ip.medications_list || p.current_medications],
    ["Recent hospitalizations", ip.recent_hospitalizations],
    ["Hospitalizations (12 mo)", md.hospitalization_history_12mo],
    ["Surgical history", md.surgical_history],
  ]);
  put("health_history", healthHistory);

  // ── Social factors ──────────────────────────────────────────────────────────
  const socialFactors = block([
    ["Likes", ip.likes],
    ["Dislikes", ip.dislikes],
    ["Preferred activities", ip.preferred_activities],
    ["Social history", ip.social_history],
  ]);
  put("social_factors", socialFactors);

  // ── Bed status ──────────────────────────────────────────────────────────────
  const bedStatus = deriveBedStatus(p.flag_bedridden, ip.ambulatory_status);
  if (bedStatus) put("bed_status", bedStatus);

  // ── Tuberculosis ────────────────────────────────────────────────────────────
  const tbResult = deriveTbResult(md.tb_test_result);
  if (tbResult) put("tb_test_result", tbResult);
  if (has(md.tb_test_date)) put("tb_test_date", md.tb_test_date);

  // ── Ambulatory ──────────────────────────────────────────────────────────────
  const amb = deriveAmbulatory(ip.ambulatory_status);
  if (amb) put("ambulatory_status", amb);
  // can_leave_unassisted maps to "can walk without assistance" — the one real
  // signal we have for the ambulatory checklist. The three evacuation-specific
  // booleans (follow instructions / use routes / evacuate quickly) are left
  // empty rather than guessed.
  const walk = yesNo(ip.can_leave_unassisted);
  if (walk !== null) put("can_walk_without_assistance", walk);

  // ── Services needed ─────────────────────────────────────────────────────────
  // Only set a service flag when we have real underlying data; unknown -> leave
  // null so it surfaces as a gap rather than a fabricated "No".
  const setService = (key, bool, explanation) => {
    if (bool === null) return;
    put(key, bool, { real: true });
    if (bool && has(explanation)) put(`${key}_explanation`, explanation, { real: true });
  };

  const dressing = adlNeedsHelp(ip.adl_dressing);
  const transfer = has(ip.transfer_ability) ? ip.transfer_ability !== "Independent" : null;
  const transferring = dressing === null && transfer === null ? null : !!(dressing || transfer);
  setService("sn_help_transferring", transferring, ip.transfer_ability);

  const bathing = adlNeedsHelp(ip.adl_bathing);
  const grooming = adlNeedsHelp(ip.adl_grooming);
  const bath = bathing === null && grooming === null ? null : !!(bathing || grooming);
  setService("sn_help_bathing", bath);

  const moving = has(ip.ambulatory_status)
    ? ip.ambulatory_status === "With assistance" || ip.ambulatory_status === "Non-ambulatory"
    : null;
  setService("sn_help_moving", moving, ip.ambulatory_status);

  const eatingAdl = adlNeedsHelp(ip.adl_eating);
  const feeding = ip.feeding_assistance === true ? true : ip.feeding_assistance === false ? false : null;
  const eating = eatingAdl === null && feeding === null ? null : !!(eatingAdl || feeding);
  setService("sn_help_eating", eating);

  const diet = has(ip.diet_type) ? ip.diet_type !== "Regular" : null;
  setService("sn_special_diet", diet, has(ip.diet_type) ? `Diet: ${ip.diet_type}` : "");

  setService("sn_toileting", adlNeedsHelp(ip.adl_toileting));

  const continence = continenceNeedsHelp(ip.adl_continence);
  setService("sn_continence", continence, ip.adl_continence_type);

  setService("sn_help_medication", adlNeedsHelp(ip.adl_medication_mgmt));

  const wandering = yesNo(ip.behavior_wandering);
  setService(
    "sn_special_observation",
    wandering,
    wandering ? "Wandering behavior noted" : "",
  );

  return {
    values,
    filledKeys,
    source: {
      residentId,
      leadId,
      hasPre: !!pre,
      hasInPerson: !!inPerson,
      hasMedical: !!medical,
      residentName: name,
    },
  };
}

export default buildLic603Prefill;
