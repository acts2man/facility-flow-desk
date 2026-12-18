// Rate form dialog: what the person picks for the Rate Disclosure & Change Addendum, turned into the
// `rate_form` the edge function fills the form with. The rules (what is required, what belongs on which
// version of the form) are the server's own, imported so the screen and the function can never disagree:
// supabase/functions/_shared/rateForm.ts. Nothing here is saved; the answers only fill the document.
import {
  validateRateForm,
  blockTotal,
  formatAmount,
  REASONS,
} from "../../supabase/functions/_shared/rateForm.ts";

export const TYPE_OPTIONS = [
  { value: "initial", label: "Initial Rate Disclosure", hint: "rates at admission, no earlier signed rate document" },
  { value: "change", label: "Rate Change", hint: "a new or adjusted rate going forward" },
  { value: "correction", label: "Rate Correction", hint: "fixing a rate recorded wrongly before" },
];

export const CORRECTED_OPTIONS = [
  { value: "original_agreement", label: "Original Admission Agreement" },
  { value: "agreement_addendum", label: "Admissions Agreement Addendum" },
  { value: "prior_rate_addendum", label: "Prior Rate Disclosure & Change Addendum" },
];

// Screen-only choice: the printed form has no such box, so it prints as the form's "Other" with this text.
export const INITIAL_REASON = "initial_admission";
export const INITIAL_REASON_PRINT = "Initial admission rate";

const REASON_TEXT = {
  [INITIAL_REASON]: "Initial admission / move-in rate",
  general_increase: "General rate increase (60+ days' written notice)",
  level_of_care: "Level-of-care increase",
  accommodation: "Change in accommodation (room type or unit)",
  initial_recuperative: "Initial Recuperative Care authorization",
  transition_program: "Transition to ongoing program funding (Wrap / ALW / CalAIM ...)",
  annual_recert: "Annual recertification or share-of-cost recalculation",
  income_change: "Change in resident's income or assets (share of cost)",
  authorization_ended: "Program authorization denied, terminated, or suspended",
  other: "Other",
};

/** The reasons printed on that version of the form, in the form's order. */
export function reasonOptions(variant) {
  const list = (REASONS[variant] || []).map((value) => ({ value, label: REASON_TEXT[value] || value }));
  return [{ value: INITIAL_REASON, label: REASON_TEXT[INITIAL_REASON] }, ...list];
}

export const BASIS_OPTIONS = [
  { value: "authorization_letter", label: "Program authorization letter" },
  { value: "share_of_cost", label: "Share-of-cost determination" },
  { value: "general_notice", label: "General increase notice" },
  { value: "other", label: "Other" },
];

const emptyBlock = () => ({ resident_amount: "", resident_per: "month", program_amount: "", program_per: "month", funding_source: "", total: "" });

/**
 * A fresh set of answers. `defaults` may carry effective_date / original_admission_date (YYYY-MM-DD),
 * responsible_party and type.
 */
export function emptyRateForm(defaults = {}) {
  return {
    type: defaults.type || "initial",
    corrected_documents: [],
    corrected_dated: "",
    correction_nature: "",
    responsible_party: defaults.responsible_party || "",
    original_admission_date: defaults.original_admission_date || "",
    reasons: (defaults.type || "initial") === "initial" ? [INITIAL_REASON] : [],
    reason_other: "",
    effective_date: defaults.effective_date || "",
    include_previous: defaults.type === "change" || defaults.type === "correction",
    previous: emptyBlock(),
    new: emptyBlock(),
    basis: [],
    basis_letter_date: "",
    basis_other: "",
  };
}

function blockPayload(b, variant) {
  const out = { resident_amount: b.resident_amount, resident_per: b.resident_amount ? b.resident_per : null, total: b.total };
  if (variant === "program_funded") {
    out.program_amount = b.program_amount;
    out.program_per = b.program_amount ? b.program_per : null;
    out.funding_source = b.funding_source;
  }
  return out;
}

/** The request's `rate_form`: only what applies to the chosen type and version of the form. */
export function toRateFormPayload(state, variant) {
  const isCorrection = state.type === "correction";
  const picked = state.reasons || [];
  const hasInitial = picked.includes(INITIAL_REASON);
  const reasons = hasInitial ? [...picked.filter((r) => r !== INITIAL_REASON && r !== "other"), "other"] : picked;
  const typedOther = (picked.includes("other") ? state.reason_other || "" : "").trim();
  const reasonOther = hasInitial ? [INITIAL_REASON_PRINT, typedOther].filter(Boolean).join("; ") : state.reason_other;
  const basis = variant === "program_funded" ? state.basis || [] : [];
  return {
    type: state.type,
    corrected_documents: isCorrection ? state.corrected_documents : [],
    corrected_dated: isCorrection ? state.corrected_dated : "",
    correction_nature: isCorrection ? state.correction_nature : "",
    responsible_party: state.responsible_party,
    original_admission_date: state.original_admission_date,
    reasons,
    reason_other: reasons.includes("other") ? reasonOther : "",
    effective_date: state.effective_date,
    previous: state.include_previous ? blockPayload(state.previous, variant) : null,
    new: blockPayload(state.new, variant),
    basis,
    basis_letter_date: basis.includes("authorization_letter") ? state.basis_letter_date : "",
    basis_other: basis.includes("other") ? state.basis_other : "",
  };
}

/** The server's own checks, run on the screen first. [] when the answers can be sent. */
export function rateFormErrors(state, variant) {
  return validateRateForm(toRateFormPayload(state, variant), variant);
}

/** "Total works out to $X" for a block, or null when it can't be worked out (per day, or blank). */
export function suggestedTotal(block, variant) {
  const t = blockTotal({ ...blockPayload(block, variant), total: "" }, variant);
  return t === null ? null : formatAmount(t);
}

export function toggleIn(list, value) {
  return (list || []).includes(value) ? list.filter((v) => v !== value) : [...(list || []), value];
}
