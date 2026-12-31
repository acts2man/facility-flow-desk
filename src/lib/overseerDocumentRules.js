// What the Administrator Overseer (role home_overseer) may see and upload on a resident's Documents tab.
// Pure rules, no imports of components, so a test can pin them.
//
// FAIL CLOSED: the VISIBLE list is an allowlist. A document type nobody has classified yet is hidden, so adding a
// new type to the existing Documents screen never shows it to an overseer by accident. The test
// src/lib/__tests__/overseerResidentEdits.documents.test.js reads the existing type list out of
// src/components/compliance/DocumentsSection.jsx and fails until every type there is classified here.
import { PIN_LOCKED_DOC_TYPES } from "@/lib/pinLockedDocTypes";
import { SENSITIVE_DOC_TYPES } from "@/lib/sensitiveDocTypes";

// Hidden for a stated reason (never listed, never offered in the upload picker).
//  - every PIN-locked type (ach_cc_form) and every type that opens only behind the one PIN (cheema_packet,
//    social_security_card): taken from the two source-of-truth sets, so a type added there is hidden here too.
//  - owner decision (contract v1): Rate Justification Letter, POI / Charity Letter, SSA application.
//    "SSA application" = the Social Security payee application (payee_application) and the income packet that
//    carries it (income_packet).
//  - money documents: they state dollar amounts or benefit income, and the overseer sees no dollar amounts.
export const OVERSEER_HIDDEN_BY_DECISION = Object.freeze([
  "rate_justification",
  "poi_charity_letter",
  "payee_application",
  "income_packet",
  "loa",
  "other",
]);
export const OVERSEER_HIDDEN_MONEY = Object.freeze([
  "sba",
  "sba_cover_sheet",
  "optional_fees_and_services",
  "rate_change_addendum",
  "calaim_contract",
  "ssi_award_letter",
  "medi_cal_noa_letter",
  "medi_cal_renewal_letter",
  "mastercare_breach_notice",
  "medi_cal_submission_receipt",
  "medi_cal_renewal_packet",
  "mc_382_authorized_rep",
  "mc_383_authorized_rep_org",
  "medi_cal_sworn_statement_gen_853",
  "medi_cal_approval_letter",
  "mc_604_ips",
]);

export const OVERSEER_HIDDEN_DOC_TYPES = new Set([
  ...PIN_LOCKED_DOC_TYPES,
  ...SENSITIVE_DOC_TYPES,
  ...OVERSEER_HIDDEN_BY_DECISION,
  ...OVERSEER_HIDDEN_MONEY,
]);

// Type -> label. This is the whole visible list: the keys ARE the allowlist.
export const OVERSEER_VISIBLE_DOC_LABELS = Object.freeze({
  lic_601: "LIC 601 Identification and Emergency Information",
  lic_602: "LIC 602A Physician's Report",
  lic_603: "LIC 603A Resident Appraisal",
  lic_625: "LIC 625 Appraisal/Needs and Services Plan",
  lic_603_preplacement: "LIC 603 Pre-Placement Appraisal",
  lic_604a: "LIC 604A Admission Agreement",
  insurance_card: "Insurance Card",
  tb_test: "TB Test",
  house_rules: "House Rules",
  admission_agreement_addendum: "Admission Agreement Addendum",
  form_603: "Form 603",
  form_604: "Form 604",
  mc_scorecard: "MC Scorecard",
  discharge_paperwork: "Hospital/ER Discharge Paperwork",
  recuperative_agreement: "Recuperative Agreement",
  face_sheet: "Face Sheet",
  lic_603_personal_rights: "LIC 603 Personal Rights",
  lic_621_personal_property: "LIC 621 Personal Property & Valuables",
  lic_9158_telecommunications: "LIC 9158 Telecommunications Device Notification",
  lic_627_emergency_consent: "LIC 627 Consent For Emergency Medical Treatment",
  drivers_license: "Driver's License/ID Card",
  conservatorship_packet: "Conservatorship Packet",
  medication_list: "Medication List",
  after_visit_summary: "After Visit Summary",
  pcs_form: "PCS Form",
  move_out_form: "Move-Out Form (Self-Discharge)",
});

export const OVERSEER_VISIBLE_DOC_TYPES = new Set(Object.keys(OVERSEER_VISIBLE_DOC_LABELS));

// Visible types she may NOT upload. Hospital / SNF discharge paperwork upload belongs to the later hold slice
// (contract v1: "Place on Hold ... paperwork upload are Slice 3, NOT now"); she can still read what is on file.
// Hospital / SNF discharge paperwork is a plain document upload (not the Discharge button), so it is uploadable now.
export const OVERSEER_NO_UPLOAD_DOC_TYPES = new Set([]);

export const OVERSEER_UPLOAD_DOC_TYPES = Object.freeze(
  Object.keys(OVERSEER_VISIBLE_DOC_LABELS).filter((t) => !OVERSEER_NO_UPLOAD_DOC_TYPES.has(t)),
);

/** May an overseer see a ResidentDocument of this type? Hidden wins over visible; unknown is hidden. */
export function isOverseerVisibleDocType(type) {
  if (!type) return false;
  if (OVERSEER_HIDDEN_DOC_TYPES.has(type)) return false;
  return OVERSEER_VISIBLE_DOC_TYPES.has(type);
}

/** May an overseer upload this type? Only a visible type that is not on the no-upload list. */
export function canOverseerUploadDocType(type) {
  return isOverseerVisibleDocType(type) && !OVERSEER_NO_UPLOAD_DOC_TYPES.has(type);
}

// CareHomeFile (migrated Trello files) rows carry no document_type, only a file name and a section. They are shown
// only when neither mentions a hidden kind of document.
const HIDDEN_NAME_PATTERNS = [
  /rate\s*(justification|letter)/i,
  /\bpoi\b/i,
  /charity/i,
  /\bssa\b/i,
  /\bssi\b/i,
  /social\s*security/i,
  /payee/i,
  /\bach\b/i,
  /credit\s*card/i,
  /cheema/i,
  /\bsba\b/i,
  /rate\s*change/i,
  /optional\s*fees/i,
  /calaim/i,
  /medi-?cal\s*(noa|notice|renewal|approval)/i,
];

export function isOverseerVisibleFileName(...texts) {
  const joined = texts.filter(Boolean).join(" ");
  return !HIDDEN_NAME_PATTERNS.some((re) => re.test(joined));
}

/**
 * Filter the two lists the Documents tab reads. Email attachments are never read here (they are unclassified).
 * @returns {{ residentDocs: object[], careHomeFiles: object[] }}
 */
export function filterOverseerDocuments({ residentDocs = [], careHomeFiles = [] } = {}) {
  return {
    residentDocs: residentDocs.filter((d) => isOverseerVisibleDocType(d?.document_type)
      && isOverseerVisibleFileName(d?.document_name)),
    careHomeFiles: careHomeFiles.filter((f) => isOverseerVisibleFileName(f?.file_name, f?.section_name, f?.card_title_or_source_group)),
  };
}

/** Options for the upload picker, in display order. */
export function overseerUploadOptions() {
  return OVERSEER_UPLOAD_DOC_TYPES.map((value) => ({ value, label: OVERSEER_VISIBLE_DOC_LABELS[value] }));
}
