/**
 * Recuperative tracking utilities — shared across BillingProfileSection and Dashboard
 *
 * The 90-day recuperative limit is per-RESIDENT, not per-profile or per-facility.
 * Days used = days since the earliest recoup_start_date across ALL recuperative
 * profiles for this resident (active + inactive), regardless of transfers.
 */

/**
 * Returns total recuperative days used for a resident.
 * @param {object} profile - The current recuperative profile (used for override flag)
 * @param {Array} allProfiles - All billing profiles for this resident (active + inactive)
 */
export function calcRecuperativeDays(profile, allProfiles) {
  // If allProfiles provided, find the earliest recoup_start_date across all recuperative profiles
  if (allProfiles && allProfiles.length > 0) {
    const recoupProfiles = allProfiles.filter(
      p => p.billing_type === "recuperative" && (p.recoup_start_date || p.start_date)
    );
    if (recoupProfiles.length === 0) return null;
    const dates = recoupProfiles.map(p => new Date(p.recoup_start_date || p.start_date));
    const earliest = new Date(Math.min(...dates));
    return Math.floor((Date.now() - earliest) / 86400000);
  }
  // Fallback: single profile (legacy callers)
  const startDate = profile.recoup_start_date || profile.start_date;
  if (!startDate) return null;
  return Math.floor((Date.now() - new Date(startDate)) / 86400000);
}

export function calcRecuperativeStatus(profile, allProfiles) {
  if (profile.billing_type !== "recuperative") return null;
  const days = calcRecuperativeDays(profile, allProfiles);
  if (days === null) return "normal";
  if (profile.recoup_override) return "normal";
  if (days >= 90) return "exceeded";
  if (days >= 85) return "critical";
  if (days >= 75) return "warning";
  return "normal";
}

export const RECUPERATIVE_STATUS_LABELS = {
  normal:   "On Track",
  warning:  "Warning (75+ days)",
  critical: "Critical (85+ days)",
  exceeded: "Limit Reached (90+)",
};

export const RECUPERATIVE_STATUS_COLORS = {
  normal:   "bg-emerald-50 text-emerald-700",
  warning:  "bg-amber-100 text-amber-700",
  critical: "bg-orange-100 text-orange-700",
  exceeded: "bg-red-100 text-red-700",
};

// Legacy exports for backward compatibility
export const calcRecoupDays = calcRecuperativeDays;
export const calcRecoupStatus = calcRecuperativeStatus;
export const RECOUP_STATUS_LABELS = RECUPERATIVE_STATUS_LABELS;
export const RECOUP_STATUS_COLORS = RECUPERATIVE_STATUS_COLORS;