/**
 * billingProfileDefaults
 *
 * Shared helpers for deriving BillingProfile schedule fields from a PayerAlias.
 *
 * IMPORTANT: When transitioning a profile (Change Payer) or creating a new
 * profile (Add Profile), schedule fields (pay_terms, rate_type,
 * recurring_frequency, billing_type) MUST be derived from the new PayerAlias.
 * They must NEVER be copied from a previous/old profile, because that leaks
 * the old payer's cadence into the new profile.
 */

import { rateTypeForAlias } from "@/lib/payerCanonical";

// payment_terms_days (number) → pay_terms enum value
export function termsFromDays(days) {
  const map = {
    0: "due_on_receipt",
    10: "net_10",
    15: "net_15",
    30: "net_30",
    45: "net_45",
    60: "net_60",
    90: "net_90",
  };
  return map[days] || "net_30";
}

// Strict variant — returns null when days is null/undefined or unmapped,
// instead of silently falling back to "net_30". Use this for form-state
// defaults so a missing/unrecognized payment_terms_days leaves the field
// blank for the operator to set, rather than baking net_30 into the DB.
export function payTermsStringFromDays(days) {
  if (days == null) return null;
  const allowed = [0, 10, 15, 30, 45, 60, 90];
  if (!allowed.includes(days)) return null;
  if (days === 0) return "due_on_receipt";
  return `net_${days}`;
}

// invoice_schedule → recurring_frequency
export function freqFromSchedule(schedule) {
  if (schedule === "15th_and_last") return "semi_monthly";
  if (
    schedule === "last_day_of_month" ||
    schedule === "1st_of_month" ||
    schedule === "20th_of_month" ||
    schedule === "15th_of_month"
  ) {
    return "monthly";
  }
  return "monthly";
}

// canonical → billing_type
export const CANONICAL_TO_BILLING_TYPE = {
  mastercare_recuperative: "recuperative",
  mastercare_long_term: "long_term",
  asc: "long_term",
  alta: "long_term",
  calaim: "long_term",
  ils: "long_term",
  kaiser: "other",
  sutter: "other",
  private_pay_full_private_pay: "private_pay",
  private_pay: "private_pay",
  charity_subsidy: "supplemental",
  a_voice_for_seniors: "long_term",
};

// Payer type → canonical alias key mapping
export const PAYER_TYPE_TO_CANONICAL = {
  MasterCare_Long_Term: "mastercare_long_term",
  MasterCare_Recuperative: "mastercare_recuperative",
  MediCal: "medi_cal",
  Kaiser: "kaiser",
  CalAIM: "calaim",
  CalPERS: "calpers",
  ILS: "ils",
  SSI: "ssi",
  SSA: "ssa",
  PrivatePay: "private_pay",
};

// Find best matching alias — payer_type canonical takes priority over fuzzy name match
export function findAlias(payerName, aliases, payerType) {
  if (!aliases?.length) return null;

  if (payerType && PAYER_TYPE_TO_CANONICAL[payerType]) {
    const canonical = PAYER_TYPE_TO_CANONICAL[payerType];
    const byType = aliases.find(a => a.canonical?.toLowerCase() === canonical);
    if (byType) return byType;
  }

  if (!payerName) return null;
  const q = payerName.trim().toLowerCase();

  return (
    aliases.find(a => a.alias?.toLowerCase() === q) ||
    aliases.find(a => a.canonical?.toLowerCase() === q) ||
    aliases.find(a => a.alias?.toLowerCase().includes(q) || q.includes(a.alias?.toLowerCase())) ||
    null
  );
}

// Apply alias-derived defaults to a form state.
// Used by Add Profile (BillingProfileSection) and Change Payer (ChangePayerDialog).
export function applyAliasDefaults(payerName, currentForm, aliases) {
  const alias = findAlias(payerName, aliases, currentForm.payer_type);
  if (!alias) return currentForm;
  const derivedBillingType = CANONICAL_TO_BILLING_TYPE[alias.canonical] ?? currentForm.billing_type;
  const derivedRateType = rateTypeForAlias(alias);
  return {
    ...currentForm,
    payer_alias_id: alias.id,
    pay_terms: termsFromDays(alias.payment_terms_days),
    rate_type: derivedRateType,
    billing_type: derivedBillingType,
    recurring_frequency: freqFromSchedule(alias.invoice_schedule),
  };
}

// Derive ONLY the schedule fields from a known alias record.
// Use this when you already have the alias and don't need name/type lookup.
// Returns: { pay_terms, rate_type, billing_type, recurring_frequency }.
export function scheduleFieldsFromAlias(alias) {
  if (!alias) return {};
  const derivedRateType = rateTypeForAlias(alias);
  return {
    pay_terms: termsFromDays(alias.payment_terms_days),
    rate_type: derivedRateType,
    billing_type: CANONICAL_TO_BILLING_TYPE[alias.canonical],
    recurring_frequency: freqFromSchedule(alias.invoice_schedule),
  };
}

// Compute the next_invoice_date for a profile from its billing start date and
// the linked PayerAlias schedule. Anchored to the START DATE — not today.
// This is what the operator needs at Add Profile time so the recurring
// billing run picks the profile up on the correct anchor date.
//
// NOTE: a legacy helper at src/lib/computeNextInvoiceDate.js anchors to
// `new Date()` (today) and is used by other create-time / catch-up flows.
// New callers should prefer this start-anchored helper. The legacy helper
// is intentionally left in place for callers that depend on today-anchored
// semantics.
//
// Schedules supported:
//   admission_date_anchored: start + (alias.billing_period_days || 30)
//   15th_and_last:
//     start day 1–15  → 15th of start month
//     start day 16+   → last day of start month
//   20th_of_month:
//     start day < 20  → 20th of start month
//     start day >= 20 → 20th of NEXT month
//   15th_of_month:
//     start day < 15  → 15th of start month
//     start day >= 15 → 15th of NEXT month
//   last_day_of_month: last day of start month
//   1st_of_month: 1st of NEXT month
//   manual / unknown: returns null (operator must enter)
export function computeNextInvoiceDateFromStart(startDateStr, alias) {
  if (!startDateStr || !alias) return null;
  const schedule = alias.invoice_schedule || null;
  if (!schedule || schedule === "manual") return null;

  // Parse YYYY-MM-DD as a local date (avoid UTC shift).
  const [y, m, d] = startDateStr.split("-").map(Number);
  if (!y || !m || !d) return null;
  const start = new Date(y, m - 1, d);
  const year = start.getFullYear();
  const month = start.getMonth(); // 0-indexed
  const day = start.getDate();
  const lastDayOfStartMonth = new Date(year, month + 1, 0).getDate();
  const pad = (n) => String(n).padStart(2, "0");
  const monthStr = pad(month + 1);

  if (schedule === "admission_date_anchored") {
    const offset = alias.billing_period_days || 30;
    const next = new Date(year, month, day + offset);
    return `${next.getFullYear()}-${pad(next.getMonth() + 1)}-${pad(next.getDate())}`;
  }

  if (schedule === "last_day_of_month") {
    return `${year}-${monthStr}-${pad(lastDayOfStartMonth)}`;
  }

  if (schedule === "15th_and_last") {
    if (day <= 15) return `${year}-${monthStr}-15`;
    return `${year}-${monthStr}-${pad(lastDayOfStartMonth)}`;
  }

  if (schedule === "20th_of_month") {
    if (day < 20) return `${year}-${monthStr}-20`;
    const nm = month === 11 ? 0 : month + 1;
    const ny = month === 11 ? year + 1 : year;
    return `${ny}-${pad(nm + 1)}-20`;
  }

  if (schedule === "15th_of_month") {
    if (day < 15) return `${year}-${monthStr}-15`;
    const nm = month === 11 ? 0 : month + 1;
    const ny = month === 11 ? year + 1 : year;
    return `${ny}-${pad(nm + 1)}-15`;
  }

  if (schedule === "1st_of_month") {
    const nm = month === 11 ? 0 : month + 1;
    const ny = month === 11 ? year + 1 : year;
    return `${ny}-${pad(nm + 1)}-01`;
  }

  return null;
}
