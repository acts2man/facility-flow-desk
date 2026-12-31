import { normalizeLegacyDiet } from "@/lib/residentDiet";
// Lead-card facts shown read-only on the assessment forms.
//
// RULE (owner, 2026-11-15): a lead-card fact is edited ONLY on the lead card.
// The Pre-Assessment and Full Assessment forms show it read-only with a
// "Change on lead card" link and never write it back.
//
// Nothing here writes anything. The *_PARKED_KEYS lists name columns that still
// exist in the database (nothing is dropped, nothing is cleared) but that the
// forms no longer collect: they are stripped from the save payload so an old
// value is never overwritten, not even with itself or a blank.
import { AGENT_PAYMENT_TYPES, sourceLabel } from "@/lib/leadCardFields";

// in_person_assessment columns the Full Assessment no longer writes.
//   internal_placement_member / outside_placement_agent / outside_placement_agent_phone
//     -> the lead card owns advisor, source and the outside company.
//     A saved value is still shown, as "Previously entered".
// placement_rate_agreed is NOT parked: it is the resident's agreed monthly rate
// ("Agreed monthly rate ($)") and the activation wizard prefills rate_amount from it.
export const IN_PERSON_PARKED_KEYS = [
  "internal_placement_member",
  "outside_placement_agent",
  "outside_placement_agent_phone",
];

// pre_assessment columns the Pre-Assessment no longer writes.
//   referral_source -> lead.source          payer_type -> lead.payer_alias_id
//   placement_fee_expected -> the lead's outside-company fee (agent_payment_*)
export const PRE_ASSESSMENT_PARKED_KEYS = [
  "referral_source",
  "payer_type",
  "placement_fee_expected",
];

// A copy of `obj` without `keys`. Used on the save payload.
export function omitKeys(obj, keys) {
  const out = { ...obj };
  for (const k of keys) delete out[k];
  return out;
}

// Read-only text for the lead's primary payer, or null when none is set.
export function leadPayerText(lead, payerAliases = []) {
  if (!lead) return null;
  if (lead.payer_not_known) return "Not known yet";
  if (!lead.payer_alias_id) return null;
  return payerAliases.find((a) => a.id === lead.payer_alias_id)?.alias || null;
}

// True when the lead's primary payer is a private-pay alias.
export function leadPayerIsPrivatePay(lead, payerAliases = []) {
  const text = leadPayerText(lead, payerAliases);
  return !!text && /^private\s*pay/i.test(text);
}

// The outside company and its fee, read from the lead. Null unless the lead
// uses an outside company (lead.using_agent). The company IS the lead's source
// (an outside-company source such as "All About Seniors", or "Other: <name>").
export function outsideCompanyInfo(lead) {
  if (!lead?.using_agent) return null;
  const type = lead.agent_payment_type;
  const amt = lead.agent_payment_amount;
  let fee = null;
  if (type === "per_contract") {
    fee = AGENT_PAYMENT_TYPES.find((t) => t.value === "per_contract")?.label || "As per agreement";
  } else if (type === "other") {
    const label = AGENT_PAYMENT_TYPES.find((t) => t.value === "other")?.label || "Specific amount";
    fee = amt != null && amt !== ""
      ? `${label} · $${Number(amt).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : label;
  }
  return { company: sourceLabel(lead) || null, fee };
}

// "Previously entered: <value>" for a parked column; null when blank.
export function previouslyEntered(value, label) {
  if (value == null) return null;
  const text = String(value).trim();
  if (text === "") return null;
  return label ? `Previously entered: ${label} - ${text}` : `Previously entered: ${text}`;
}

// ── Unsaved changes ─────────────────────────────────────────────────────────
export const UNSAVED_LEAVE_PROMPT = "You have unsaved changes. Leave without saving?";

// True when `form` differs from the `baseline` it started from (shallow; every
// value on these forms is a primitive).
export function formIsDirty(form, baseline) {
  const keys = new Set([...Object.keys(form || {}), ...Object.keys(baseline || {})]);
  for (const k of keys) {
    const a = form?.[k] ?? "";
    const b = baseline?.[k] ?? "";
    if (a !== b) return true;
  }
  return false;
}

// May the user leave for the lead card? Nothing changed: yes, no question.
// Changed: only if they confirm. `confirmFn` is window.confirm in the app.
export function mayLeaveForLeadCard(dirty, confirmFn) {
  if (!dirty) return true;
  return !!confirmFn(UNSAVED_LEAVE_PROMPT);
}

// ── Full Assessment save / load (used by InPersonAssessmentForm) ────────────
// What the form sends: the whole form minus the parked columns, with
// fall_history turned into the boolean its column holds. placement_rate_agreed
// IS sent (it is the resident's agreed monthly rate).
export function buildInPersonPayload(data) {
  const payload = omitKeys(data, IN_PERSON_PARKED_KEYS);
  for (const key of IN_PERSON_BOOLEAN_KEYS) {
    if (key in payload) payload[key] = toBooleanOrNull(payload[key]);
  }
  // Text columns with a CHECK that allows only a fixed list or NULL: an unanswered "" is rejected
  // (in_person_assessment_diet_in_rate_check, 2026-12-29), so send NULL instead.
  for (const key of IN_PERSON_NULL_IF_BLANK_KEYS) {
    if (key in payload && (payload[key] === "" || payload[key] === undefined)) payload[key] = null;
  }
  return payload;
}

// in_person_assessment columns whose Postgres type is boolean (read from live,
// 2026-11-30). The form keeps these as "" (unanswered), "Yes" / "No" or a real
// boolean, and an unanswered "" sent to a boolean column is rejected with
// `invalid input syntax for type boolean: ""`, so each is turned into
// true / false / null before the save. Some are hidden until a parent answer
// is Yes (vehicle documents, oxygen, insulin), so they stay "" and used to
// block every save.
export const IN_PERSON_BOOLEAN_KEYS = [
  "active_vehicle_insurance", "can_leave_unassisted", "diabetes_self_managed", "dialysis",
  "dnr_form_on_file", "fall_history", "feeding_assistance", "form_602a_marked_correctly",
  "has_vehicle", "hospice_enrolled", "interpreter_needed", "mental_health_agency_linked",
  "mental_health_history", "owns_cell_phone", "oxygen_self_managed", "smoking",
  "valid_drivers_license", "valid_vehicle_registration", "weight_loss", "wounds_present",
];

export const IN_PERSON_NULL_IF_BLANK_KEYS = ["diet_in_rate", "diet_reason", "food_texture"];

// "Yes" / true -> true, "No" / false -> false, anything else (blank, "N/A",
// undefined) -> null (not answered).
export function toBooleanOrNull(v) {
  if (v === true || v === "Yes") return true;
  if (v === false || v === "No") return false;
  return null;
}

// What the form shows when it opens: the defaults overlaid with the saved row
// (fall_history rendered as Yes/No).
export function inPersonFormFromRow(existing, defaults) {
  if (!existing) return defaults;
  const merged = { ...defaults, ...existing };
  if (typeof existing.fall_history === "boolean") merged.fall_history = existing.fall_history ? "Yes" : "No";
  Object.assign(merged, normalizeLegacyDiet(existing)); // old label values -> shared diet codes
  return merged;
}
