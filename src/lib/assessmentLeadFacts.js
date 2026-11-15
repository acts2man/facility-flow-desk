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
//   placement_rate_agreed -> parked; the owner has not yet decided what it means.
//     A saved value is still shown, as "Previously entered".
export const IN_PERSON_PARKED_KEYS = [
  "internal_placement_member",
  "outside_placement_agent",
  "outside_placement_agent_phone",
  "placement_rate_agreed",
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

// "Previously entered" text for a parked numeric value; null when blank.
export function previouslyEnteredDollars(value) {
  if (value == null || String(value).trim() === "") return null;
  const n = Number(value);
  const shown = Number.isFinite(n)
    ? n.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 })
    : String(value);
  return `Previously entered: $${shown}`;
}
