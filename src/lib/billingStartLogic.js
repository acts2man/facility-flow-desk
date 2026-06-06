/**
 * Billing Start Logic
 * Handles proration and go-live date calculation for both new and imported residents.
 */

import { getDaysInMonth, parseISO, isValid } from "date-fns";

/**
 * Returns the effective billing start date for a profile.
 * For imported residents: start_date (go-live), preserving move_in_date_override historically.
 * For new residents: start_date (defaults to move-in date).
 */
export function getEffectiveBillingStart(profile) {
  return profile.start_date || null;
}

/**
 * Determines if a profile should generate invoices.
 * Imported profiles must have billing_active = true before invoices are generated.
 */
export function isBillingActive(profile) {
  // If explicitly set to false, respect it
  if (profile.billing_active === false) return false;
  // Default: active (covers new residents and already-activated imported ones)
  return true;
}

/**
 * Calculates proration for a mid-cycle start using daily rate logic.
 * @param {number} monthlyRate - Full monthly rate
 * @param {string} startDateStr - YYYY-MM-DD start date
 * @param {string} periodEndStr - YYYY-MM-DD last day of the billing period
 * @returns {{ proratedAmount: number, daysInPeriod: number, totalDays: number, isFullMonth: boolean }}
 */
export function calcProration(monthlyRate, startDateStr, periodEndStr) {
  if (!startDateStr || !periodEndStr) return null;
  const start = parseISO(startDateStr);
  const end = parseISO(periodEndStr);
  if (!isValid(start) || !isValid(end)) return null;

  const totalDays = getDaysInMonth(start);
  const dayOfMonth = start.getDate();
  const remainingDays = totalDays - dayOfMonth + 1;
  const isFullMonth = dayOfMonth === 1;

  const dailyRate = monthlyRate / totalDays;
  const proratedAmount = isFullMonth ? monthlyRate : Math.round(dailyRate * remainingDays * 100) / 100;

  return {
    proratedAmount,
    daysInPeriod: remainingDays,
    totalDays,
    isFullMonth,
    dailyRate: Math.round(dailyRate * 100) / 100,
  };
}

/**
 * Generates a human-readable summary of billing start logic for display.
 */
export function getBillingStartSummary(profile, residentMoveInDate) {
  if (!profile) return null;

  const isImported = !!profile.is_imported;
  const isBillingOn = isBillingActive(profile);
  const effectiveStart = getEffectiveBillingStart(profile);
  const moveIn = residentMoveInDate || profile.move_in_date_override;

  if (isImported) {
    return {
      mode: "imported",
      label: "Imported Resident",
      moveInDate: moveIn,
      billingStartDate: effectiveStart,
      goLiveDate: profile.go_live_date || null,
      billingActive: isBillingOn,
      note: isBillingOn
        ? `Billing active from ${effectiveStart}. Historical move-in: ${moveIn || "unknown"}.`
        : `Billing NOT yet active. Go-live date: ${effectiveStart || "not set"}. Historical move-in preserved: ${moveIn || "unknown"}.`,
    };
  }

  return {
    mode: "new",
    label: "New Resident",
    moveInDate: moveIn,
    billingStartDate: effectiveStart,
    goLiveDate: null,
    billingActive: true,
    note: effectiveStart ? `Billing starts ${effectiveStart} (move-in date).` : "Billing start date not set.",
  };
}

/**
 * Validates billing start fields before save.
 */
export function validateBillingStart(profile) {
  const errors = [];
  if (!profile.start_date) errors.push("Billing start date is required.");
  if (profile.is_imported && !profile.move_in_date_override) {
    errors.push("Imported profiles should have the historical move-in date recorded.");
  }
  return errors;
}