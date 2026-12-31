// MasterCare ECM Referral auto-fill mapping.
//
// Pure data layer for the MasterCare ECM Referral generator: given a resident (or
// a pre-conversion lead) id, gather the structured assessment data we already
// captured and shape it into an object keyed by the referral PDF's EXACT AcroForm
// field names, so the generator can spread it into state, let the rep complete
// the gaps, and hand the final values straight to the fill Edge Function.
//
// Assessment keying mirrors lic603Mapping: during the lead phase every assessment
// row is written with resident_id = LEAD.id; on conversion only InPersonAssessment
// rows are re-pointed to the new Resident.id, while PreAssessment stays keyed to
// the lead id. So a converted resident's data is split across two ids. This
// resolver probes each table across [residentId, leadId] and takes the first hit,
// so it works for BOTH a pre-conversion lead id and a converted resident id.
//
// The AcroForm field names are mangled (extracted verbatim from the fillable PDF)
// and are the source of truth for the whole feature — the generator renders from
// the same registry and the Edge Function sets fields by these exact names, so
// there is no translation layer to drift.

import { base44 } from "@/api/base44Client";

// ── AcroForm field names (VERBATIM from the MasterCare ECM Referral PDF) ────────
// The five referrer text fields share one long mangled prefix (the whole
// referral-source header line got concatenated onto each field name).
const REFERRER_PREFIX =
  "Hospital Primary medical group PMG PCP Clinic Enhanced Care Management ECM provider Other";

export const MC_TEXT = {
  REFERRING_INDIVIDUAL: `${REFERRER_PREFIX}Referring individual name`,
  REFERRING_ORG: `${REFERRER_PREFIX}Referring organization name`,
  REFERRER_PHONE: `${REFERRER_PREFIX}Referrer phone number`,
  REFERRER_FAX: `${REFERRER_PREFIX}Referrer fax number`,
  REFERRER_EMAIL: `${REFERRER_PREFIX}Referrer email address`,
  MEMBER_NAME: "Member name",
  MEMBER_CIN: "Member MediCal client ID  CIN", // NB: double space is in the PDF
  MEMBER_DOB: "Member DOB",
  MEMBER_ADDRESS: "Member address",
  MEMBER_PHONE: "Member primary phone number",
  BEST_TIME: "Best time to contact",
  MEMBER_PRONOUN: "Member preferred pronoun",
  CAREGIVER_NAME: "Caregiver name",
  CAREGIVER_PHONE: "Caregivers phone number if available",
  CONTACT_PFE: "Contact Phonefaxemail",
  ADD_NOTES: "Add Notes 3",
};

export const MC_CHECK = {
  SOURCE_OTHER: "Other",
  POF_SNF_TRANSITION: "Adult  Nursing Facility Resident Transition to Community",
  POF_LTC_AT_RISK: "Adult  LTC Eligible At Risk for Institutionalization",
  DIABETES: "Diabetes",
  CKD_DEMENTIA: "Chronic kidney disease Dementia",
  SUD: "SUD",
  LIMITED_SOCIAL: "Limited social supportisolated creating poor quality of life",
  BARRIERS_SELFMGMT: "Barriers to selfmanagementpoor treatment adherence",
  // "Member provides consent for requested services: [ ] Yes or [ ] No" - the Yes box is the
  // PDF field named "undefined" (left of "undefined_2", the No box; read from the widget positions).
  CONSENT_YES: "undefined",
  ATTEST_VALIDATED: "By checking this box you are attesting that all information provided on this form has been validated",
};

// Owner decision 2026-12-28: consent "Yes" and the "attesting ... validated" box start checked
// (staff can untick either before generating). The "No" box is never sent.
export const MC_HUMAN_ONLY = Object.freeze(["undefined_2"]);

// Where MasterCare's reply goes. A code constant on purpose (app_config is writable by any signed-in user).
// Decision made WITHOUT a firm answer (2026-12-31): the placement-routed senior advisors inbox, replacing the old
// Gmail address. residentservices@inbox.sacseniorcarecrm.com is the alternative if leadership prefers.
export const REFERRAL_RETURN_EMAIL = "senioradvisors@inbox.sacseniorcarecrm.com";

// Hardcoded referral standards: Sacramento Senior Care's office details (owner, 2026-12-28).
// These never vary by resident or home.
export const MC_STATIC = Object.freeze({
  [MC_TEXT.REFERRING_ORG]: "Sacramento Senior Care",
  [MC_TEXT.REFERRER_PHONE]: "916-538-6066",
  [MC_TEXT.REFERRER_FAX]: "916-367-5336",
  [MC_TEXT.REFERRER_EMAIL]: REFERRAL_RETURN_EMAIL,
  [MC_CHECK.SOURCE_OTHER]: true,
  [MC_CHECK.CONSENT_YES]: true,
  [MC_CHECK.ATTEST_VALIDATED]: true,
});

// The owner's login never prints its own name on a company document (standing rule); for that
// login the referring individual is left blank to type in.
const OWNER_USER_ID = "41e48971-5109-4b7f-b81c-02177f6cf06a";

/** Referring individual = the signed-in person creating the form (blank for the owner login). */
export function referringIndividualName(user) {
  if (!user || user.id === OWNER_USER_ID) return "";
  const name = String(user.full_name || [user.first_name, user.last_name].filter(Boolean).join(" ") || "").trim();
  return name;
}

// UI section registry — drives the generator's editable form AND tells the
// generator which keys are text vs checkbox and which are static (never a "gap").
export const MC_FORM_SECTIONS = [
  {
    title: "Referral Source",
    hint: "Sacramento Senior Care is a placement org, so the source is \"Other\". The other five source boxes stay unchecked.",
    fields: [
      { key: MC_CHECK.SOURCE_OTHER, label: "Referral source: Other", kind: "checkbox", static: true },
    ],
  },
  {
    title: "Referrer",
    fields: [
      { key: MC_TEXT.REFERRING_INDIVIDUAL, label: "Referring individual name", kind: "text", hint: "The person signed in and creating this form." },
      { key: MC_TEXT.REFERRING_ORG, label: "Referring organization name", kind: "text", static: true },
      { key: MC_TEXT.REFERRER_PHONE, label: "Referrer phone number", kind: "text", static: true },
      { key: MC_TEXT.REFERRER_FAX, label: "Referrer fax number", kind: "text", static: true },
      { key: MC_TEXT.REFERRER_EMAIL, label: "Referrer email address", kind: "text", static: true },
    ],
  },
  {
    title: "Member",
    fields: [
      { key: MC_TEXT.MEMBER_NAME, label: "Member name", kind: "text" },
      { key: MC_TEXT.MEMBER_CIN, label: "Medi-Cal client ID (CIN)", kind: "text" },
      { key: MC_TEXT.MEMBER_DOB, label: "Member DOB", kind: "text" },
      { key: MC_TEXT.MEMBER_ADDRESS, label: "Member address", kind: "text", optional: true, hint: "Left blank on purpose for the home to fill in (owner, 2026-12-28)." },
      { key: MC_TEXT.MEMBER_PHONE, label: "Member primary phone number", kind: "text", optional: true },
      { key: MC_TEXT.BEST_TIME, label: "Best time to contact", kind: "text", optional: true },
      { key: MC_TEXT.MEMBER_PRONOUN, label: "Member preferred pronoun", kind: "text", optional: true, hint: "Manual only — never auto-filled." },
    ],
  },
  {
    title: "Caregiver / Contact",
    fields: [
      { key: MC_TEXT.CAREGIVER_NAME, label: "Caregiver name", kind: "text", optional: true },
      { key: MC_TEXT.CAREGIVER_PHONE, label: "Caregiver's phone number (if available)", kind: "text", optional: true },
      { key: MC_TEXT.CONTACT_PFE, label: "Contact phone / fax / email", kind: "text", optional: true },
    ],
  },
  {
    title: "Population of Focus",
    hint: "Pre-checked from assessment data — confirm before generating.",
    fields: [
      { key: MC_CHECK.POF_SNF_TRANSITION, label: "Adult — Nursing Facility Resident Transition to Community", kind: "checkbox" },
      { key: MC_CHECK.POF_LTC_AT_RISK, label: "Adult — LTC Eligible / At Risk for Institutionalization", kind: "checkbox" },
    ],
  },
  {
    title: "Clinical Conditions",
    hint: "Only conditions derivable from structured assessment flags are pre-checked this slice. Add the rest by hand (AI suggestions land in a later slice).",
    fields: [
      { key: MC_CHECK.DIABETES, label: "Diabetes", kind: "checkbox" },
      { key: MC_CHECK.CKD_DEMENTIA, label: "Chronic kidney disease / Dementia", kind: "checkbox" },
      { key: MC_CHECK.SUD, label: "Substance use disorder (SUD)", kind: "checkbox" },
      { key: MC_CHECK.LIMITED_SOCIAL, label: "Limited social support / isolated", kind: "checkbox" },
      { key: MC_CHECK.BARRIERS_SELFMGMT, label: "Barriers to self-management / poor treatment adherence", kind: "checkbox" },
    ],
  },
  {
    title: "Consent & attestation",
    hint: "Checked by default. Untick either one if it is not true for this person.",
    fields: [
      { key: MC_CHECK.CONSENT_YES, label: "Member provides consent for requested services: Yes", kind: "checkbox" },
      { key: MC_CHECK.ATTEST_VALIDATED, label: "I attest that all information on this form has been validated", kind: "checkbox" },
    ],
  },
  {
    title: "Notes",
    fields: [
      { key: MC_TEXT.ADD_NOTES, label: "Additional notes", kind: "textarea", optional: true },
    ],
  },
];

// Flat key metadata derived from the sections, for the generator + payload builder.
export const MC_ALL_FIELDS = MC_FORM_SECTIONS.flatMap((s) => s.fields);
export const MC_TEXT_KEYS = MC_ALL_FIELDS.filter((f) => f.kind !== "checkbox").map((f) => f.key);
export const MC_CHECK_KEYS = MC_ALL_FIELDS.filter((f) => f.kind === "checkbox").map((f) => f.key);

// ── Value helpers ───────────────────────────────────────────────────────────
const has = (v) => v !== undefined && v !== null && String(v).trim() !== "";
const firstOf = (...vals) => vals.find((v) => has(v)) ?? "";

// Flags come back as booleans, "Yes"/"No", "true"/"false", or 1/0 depending on the
// form that wrote them — normalise to a strict boolean.
const truthy = (v) =>
  v === true || v === 1 || ["true", "yes", "y", "1"].includes(String(v).trim().toLowerCase());

const NEEDS_HELP = new Set(["Needs assistance", "Fully dependent", "Dependent"]);
const needsHelp = (v) => has(v) && NEEDS_HELP.has(String(v).trim());

const fullName = (r) => [r?.first_name, r?.last_name].filter(Boolean).join(" ").trim();

// 'YYYY-MM-DD' (or ISO) -> 'MM/DD/YYYY' for the referral's text DOB field. Returns
// the raw value untouched if it isn't a parseable date.
function formatDob(dob) {
  if (!has(dob)) return "";
  const raw = String(dob);
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[2]}/${m[3]}/${m[1]}`;
  return raw;
}

// Pick the most relevant row: prefer status === "complete", then most recent.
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

// Read the latest row for an entity across candidate ids; a failing table read
// must not abort the whole prefill.
async function latestForEntity(entityName, candidateIds) {
  for (const id of candidateIds) {
    if (!id) continue;
    try {
      const rows = await base44.entities[entityName].filter({ resident_id: id });
      const latest = pickLatest(rows);
      if (latest) return latest;
    } catch (err) {
      console.warn(`[mcReferralMapping] ${entityName} read failed for ${id}:`, err?.message || err);
    }
  }
  return null;
}

/**
 * Build a MasterCare ECM Referral prefill for a resident (or pre-conversion lead) id.
 *
 * @param {string} id
 * @returns {Promise<{ values: object, filledKeys: string[], source: object }>}
 *   - values:     partial state keyed by AcroForm field name (text -> string,
 *                 checkbox -> boolean). Static config + everything derivable from
 *                 structured data; legal attestations are never included.
 *   - filledKeys: text keys that received a real value, so the UI can flag gaps.
 *   - source:     resolution + save-target metadata for the generator.
 */
export async function buildMCReferralPrefill(id) {
  if (!id) throw new Error("buildMCReferralPrefill: id is required");

  // Resolve the person. `id` may be a Resident id OR a Lead id (the picker
  // surfaces both).
  let resident = null;
  try {
    resident = await base44.entities.Resident.get(id);
  } catch (err) {
    console.warn("[mcReferralMapping] Resident.get failed:", err?.message || err);
  }

  let lead = null;
  try {
    const byConversion = await base44.entities.Lead.filter({ converted_resident_id: id });
    lead = byConversion?.[0] || null;
  } catch (err) {
    console.warn("[mcReferralMapping] Lead conversion lookup failed:", err?.message || err);
  }
  if (!lead && !resident) {
    try {
      lead = await base44.entities.Lead.get(id);
    } catch (err) {
      console.warn("[mcReferralMapping] Lead.get failed:", err?.message || err);
    }
  }

  const leadId = lead?.id || (resident ? null : id);
  const candidates = [id, leadId].filter((v, i, a) => v && a.indexOf(v) === i);

  const [pre, inPerson] = await Promise.all([
    latestForEntity("PreAssessment", candidates),
    latestForEntity("InPersonAssessment", candidates),
  ]);
  const p = pre || {};
  const ip = inPerson || {};

  // Resolve the resident's assigned facility (leads generally have none) to seed
  // the referrer phone + member address defaults. The UI facility dropdown can
  // override both.
  let facility = null;
  const defaultFacilityId = resident?.assigned_facility_id || null;
  if (defaultFacilityId) {
    try {
      facility = await base44.entities.Facility.get(defaultFacilityId);
    } catch (err) {
      console.warn("[mcReferralMapping] Facility.get failed:", err?.message || err);
    }
  }

  const values = {};
  const filledKeys = [];
  const put = (key, value, { real = has(value) } = {}) => {
    values[key] = value;
    if (real) filledKeys.push(key);
  };

  // ── Static / config ─────────────────────────────────────────────────────────
  for (const [key, val] of Object.entries(MC_STATIC)) put(key, val, { real: typeof val !== "boolean" });

  // Referring individual: the signed-in person, set by the generator (referringIndividualName).

  // ── Member ──────────────────────────────────────────────────────────────────
  put(MC_TEXT.MEMBER_NAME, fullName(resident) || fullName(lead));
  put(MC_TEXT.MEMBER_CIN, firstOf(resident?.medi_cal_cin, lead?.medi_cal_cin, p.cin_number));
  put(MC_TEXT.MEMBER_DOB, formatDob(resident?.date_of_birth || lead?.date_of_birth));
  // Member address: left blank for the home to fill in (owner, 2026-12-28).
  put(MC_TEXT.MEMBER_ADDRESS, "");
  put(MC_TEXT.MEMBER_PRONOUN, ""); // manual only
  put(MC_TEXT.MEMBER_PHONE, "");
  put(MC_TEXT.BEST_TIME, "Anytime", { real: false }); // default, not a "captured" value

  // ── Caregiver / contact ─────────────────────────────────────────────────────
  put(MC_TEXT.CAREGIVER_NAME, firstOf(resident?.responsible_party_name, p.rp_name));
  put(MC_TEXT.CAREGIVER_PHONE, firstOf(resident?.responsible_party_phone, p.rp_phone_primary));
  put(MC_TEXT.CONTACT_PFE, firstOf(resident?.responsible_party_email, p.rp_email));

  put(MC_TEXT.ADD_NOTES, "");

  // ── Population of focus (pre-check + human confirm) ──────────────────────────
  // Coming FROM a skilled-nursing facility -> transition-to-community population.
  put(MC_CHECK.POF_SNF_TRANSITION, String(p.current_location_type || "").toUpperCase() === "SNF", { real: false });
  // Default-check "At risk for institutionalization" — every SSC→MasterCare ECM
  // referral is for an at-risk member; the rep confirms/unchecks. (Payer-specific
  // conditioning to MasterCare Long-Term is deferred to the payer-aware slice.)
  put(MC_CHECK.POF_LTC_AT_RISK, true, { real: false });

  // ── Conditions (derivable-from-flags only this slice) ────────────────────────
  put(MC_CHECK.DIABETES, truthy(ip.diabetes_insulin) || truthy(p.flag_insulin_dependent), { real: false });
  put(
    MC_CHECK.CKD_DEMENTIA,
    truthy(ip.dialysis) || truthy(p.flag_dialysis) ||
      truthy(p.flag_dementia) || truthy(p.flag_alzheimers) || has(ip.cognition_diagnosis),
    { real: false },
  );
  put(MC_CHECK.SUD, has(ip.substance_history), { real: false });
  // No deterministic signal for social isolation from free text -> leave for human/AI-later.
  put(MC_CHECK.LIMITED_SOCIAL, false, { real: false });
  // Clear structured signal: medication management needs assistance/dependent.
  put(MC_CHECK.BARRIERS_SELFMGMT, needsHelp(ip.adl_medication_mgmt), { real: false });

  // Save target: a resident_document row needs a real Resident id (FK). Use the
  // resident id when the subject is (or converted to) a resident; a pure
  // pre-conversion lead has none this slice.
  const saveResidentId = resident?.id || lead?.converted_resident_id || null;

  return {
    values,
    filledKeys,
    source: {
      inputId: id,
      residentId: resident?.id || null,
      leadId,
      isResident: !!resident,
      saveResidentId,
      defaultFacilityId,
      hasPre: !!pre,
      hasInPerson: !!inPerson,
      subjectName: values[MC_TEXT.MEMBER_NAME] || "",
      firstName: (resident || lead)?.first_name || "",
      lastName: (resident || lead)?.last_name || "",
    },
  };
}

/**
 * Split the flat form state into the Edge Function payload shape, asserting the
 * legal attestations are never included.
 * @param {object} state - form state keyed by AcroForm field name
 * @returns {{ text_fields: Record<string,string>, checkboxes: Record<string,boolean> }}
 */
export function buildMCReferralPayload(state) {
  const text_fields = {};
  for (const key of MC_TEXT_KEYS) {
    if (MC_HUMAN_ONLY.includes(key)) continue;
    text_fields[key] = state[key] == null ? "" : String(state[key]);
  }
  const checkboxes = {};
  for (const key of MC_CHECK_KEYS) {
    if (MC_HUMAN_ONLY.includes(key)) continue;
    checkboxes[key] = state[key] === true;
  }
  return { text_fields, checkboxes };
}

export default buildMCReferralPrefill;
