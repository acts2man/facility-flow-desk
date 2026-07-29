// ── Custom rate exceptions (billing_profile.rate_exception_*) ─────────────────
//
// A "custom rate" is an APPROVED deviation from the standard / SBA rate on a
// billing profile. Every consumer (the resident-profile banner, the billing
// profile editor, the Custom Rates report) reads its labels and formatting from
// this module so the vocabulary stays identical across screens.
//
// THE ONLY SIGNAL IS THE BOOLEAN. A profile carries a custom rate when
// `rate_exception === true` — nothing else. Never infer the flag from
// rate_exception_reason, rate_exception_notes, or by comparing rate_amount
// against a default: `rate_exception_notes` doubles as a general-purpose profile
// notes field on UNFLAGGED profiles (e.g. "Discharged/moved out 06/02/26"), so
// treating it as a signal produces phantom banners.
//
// DB CHECK CONSTRAINT: rate_exception = true REQUIRES a non-empty
// rate_exception_authorized_by. Saving the flag on with no authorizer throws at
// the database, so callers must validate client-side first.

/** rate_exception_reason code → human label. */
export const RATE_EXCEPTION_REASON_LABELS = {
  approved_discount: "Approved discount",
  legacy_qb_rate: "Legacy QuickBooks rate",
  negotiated_rate: "Negotiated rate",
  hardship: "Hardship / family circumstance",
  bed_lease_arrangement: "Bed-lease arrangement",
  other: "Other",
};

/** Select options for the reason picker, in picklist order. */
export const RATE_EXCEPTION_REASON_OPTIONS = Object.entries(RATE_EXCEPTION_REASON_LABELS)
  .map(([value, label]) => ({ value, label }));

/**
 * Human label for a reason code. Unknown / legacy codes (this column predates
 * the picklist and holds values like "cm" or "negotiated") fall back to the raw
 * stored value rather than rendering blank.
 */
export function rateExceptionReasonLabel(code) {
  if (!code) return null;
  return RATE_EXCEPTION_REASON_LABELS[code] || code;
}

/** Named approvers offered by the editor. "Other" reveals a free-text input. */
export const RATE_EXCEPTION_AUTHORIZERS = ["Mark", "Javier", "Nina"];

/** True only when the profile is explicitly flagged. */
export function isRateExceptionFlagged(profile) {
  return profile?.rate_exception === true;
}

/** Active + flagged profiles only — what the resident banner renders. */
export function activeRateExceptionProfiles(profiles) {
  return (profiles || []).filter(p => isRateExceptionFlagged(p) && p.status === "active");
}

/**
 * Does the rate exception actually OWN rate_exception_notes on this profile?
 *
 * The column does double duty: on unflagged profiles it is the de-facto general
 * billing-profile notes field (9 live profiles carry things like
 * "Discharged/moved out 06/02/26" or "Resident R&B portion $500.00/mo -
 * charity/subsidy, not invoiced"). Notes are exception-owned only when the
 * exception itself left a mark: the flag is on, or a reason / authorizer was
 * recorded. Anything else is unrelated text that must not be presented as
 * approval justification.
 */
export function exceptionOwnsNotes(profile) {
  if (!profile) return false;
  if (profile.rate_exception === true) return true;
  return !!(profile.rate_exception_reason || (profile.rate_exception_authorized_by || "").trim());
}

/**
 * The unrelated general-purpose note squatting in rate_exception_notes, if
 * that's what the column holds. Callers show it as read-only context instead of
 * prefilling it into the exception form.
 *
 * @returns {string|null}
 */
export function generalPurposeNote(profile) {
  if (!profile || exceptionOwnsNotes(profile)) return null;
  return (profile.rate_exception_notes || "").trim() || null;
}

/** rate_type → rate suffix. Unknown types get no suffix. */
export function rateSuffix(rateType) {
  switch (rateType) {
    case "monthly": return "/mo";
    case "daily": return "/day";
    case "flat_period": return "/period";
    default: return "";
  }
}

/**
 * USD with 2 decimals and thousands separators, e.g. 4250 → "$4,250.00".
 * Returns null (not "$0.00" / "—") for absent values so callers can omit the
 * fragment entirely.
 */
export function formatRateMoney(amount) {
  if (amount === null || amount === undefined || amount === "") return null;
  const n = Number(amount);
  if (!Number.isFinite(n)) return null;
  return n.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/** "$4,250.00/mo" — money + rate suffix, or null when the amount is absent. */
export function formatRateWithSuffix(amount, rateType) {
  const money = formatRateMoney(amount);
  if (money === null) return null;
  return `${money}${rateSuffix(rateType)}`;
}

/**
 * rate_exception_approved_at is a Postgres `date` ("2026-06-02"), never an
 * instant. Reformat the string directly — passing it through `new Date()` would
 * parse it as UTC midnight and render the previous day in Pacific Time.
 *
 * @returns {string|null} e.g. "6/2/2026"
 */
export function formatApprovalDate(dateStr) {
  if (!dateStr) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dateStr));
  if (!m) return String(dateStr);
  const [, y, mo, d] = m;
  return `${Number(mo)}/${Number(d)}/${y}`;
}

/**
 * Actual rate vs. the recorded standard rate. Negative dollars = billing below
 * standard (a discount).
 *
 * @returns {{dollars: number, percent: number|null}|null} null when no standard
 *   rate is recorded; `percent` is null when the standard rate is 0.
 */
export function rateExceptionVariance(profile) {
  const standard = profile?.rate_exception_standard_rate;
  if (standard === null || standard === undefined || standard === "") return null;
  const std = Number(standard);
  const actual = Number(profile?.rate_amount);
  if (!Number.isFinite(std) || !Number.isFinite(actual)) return null;
  return {
    dollars: actual - std,
    percent: std === 0 ? null : ((actual - std) / std) * 100,
  };
}

/**
 * Client-side mirror of the DB check constraint plus the editor's required
 * fields. Returns a field → message map; empty object means "safe to save".
 *
 * @param {{rate_exception?: boolean, rate_exception_authorized_by?: string, rate_exception_reason?: string}} form
 */
export function validateRateException(form) {
  const errors = {};
  if (!form?.rate_exception) return errors;
  if (!(form.rate_exception_authorized_by || "").trim()) {
    errors.rate_exception_authorized_by = "Approved by is required for a custom rate.";
  }
  if (!form.rate_exception_reason) {
    errors.rate_exception_reason = "Select a reason for the custom rate.";
  }
  return errors;
}
