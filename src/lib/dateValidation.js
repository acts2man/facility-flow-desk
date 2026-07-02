/**
 * dateValidation
 *
 * Shared validators + safe-format helper for user-entered date strings
 * (HTML <input type="date">, format YYYY-MM-DD). Created in response to
 * the Patricia Greene incident (2026-05-14) where a BillingProfile.start_date
 * of "0026-05-01" silently cascaded into invoice prefixes like
 * "LLC0006-INV-1926-0001", and extended after the wizard-white-screen
 * incident where format(parseISO("0"), ...) threw RangeError mid-render.
 *
 * Two validation outcomes:
 *   - WARNING: year is within the valid window but does not equal current
 *     year. Operator-confirmable; does NOT block save.
 *   - ERROR: year is outside [currentYear-1, currentYear+1]. Blocks save.
 *
 * safeFormat() is the rendering-safe wrapper around date-fns format/parseISO.
 */

import { format, parseISO, isValid, differenceInCalendarDays } from "date-fns";

const TOLERANCE_YEARS = 1;
// ~1 year, used by the soft (non-blocking) invoice-date validator below.
const TOLERANCE_DAYS = 366;

export function currentYearPT() {
  return Number(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
    }).format(new Date())
  );
}

/**
 * Validates a YYYY-MM-DD date string. Returns one of:
 *   { kind: 'ok' }                              — empty input or in current year
 *   { kind: 'warning', message }                — within tolerance but not current year
 *   { kind: 'error',   message }                — outside tolerance or malformed
 */
export function validateYearInRange(dateStr, currentYear = currentYearPT()) {
  if (!dateStr) return { kind: 'ok' };

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) {
    return { kind: 'error', message: 'Date must be in YYYY-MM-DD format (4-digit year).' };
  }

  const year = Number(match[1]);
  const min = currentYear - TOLERANCE_YEARS;
  const max = currentYear + TOLERANCE_YEARS;

  if (year < min || year > max) {
    return { kind: 'error', message: `Year must be between ${min} and ${max}.` };
  }

  if (year !== currentYear) {
    return { kind: 'warning', message: `Is this the correct year? Current year is ${currentYear}.` };
  }

  return { kind: 'ok' };
}

/**
 * Soft date validator for back-datable business documents (invoices, including
 * legacy back-entry). Unlike validateYearInRange, an out-of-window date is a
 * NON-BLOCKING warning — never an error. Only a malformed / unparseable /
 * impossible calendar date blocks. This lets an accountant enter, e.g., a
 * July 2024 QuickBooks invoice without being hard-stopped, while still flagging
 * a likely fat-finger.
 *
 *   { kind: 'ok' }                 — empty, or within ~1 year of today
 *   { kind: 'warning', message }   — more than ~1 year in the past / future
 *   { kind: 'error',   message }   — malformed / unparseable / impossible date
 */
export function validateInvoiceDate(dateStr, now = new Date()) {
  if (!dateStr) return { kind: 'ok' };

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) {
    return { kind: 'error', message: 'Date must be in YYYY-MM-DD format (4-digit year).' };
  }

  const d = parseISO(dateStr);
  if (!isValid(d)) {
    return { kind: 'error', message: 'Enter a valid calendar date.' };
  }

  const days = differenceInCalendarDays(d, now);
  if (days < -TOLERANCE_DAYS) {
    return { kind: 'warning', message: 'Date is in the past — double-check for entry errors.' };
  }
  if (days > TOLERANCE_DAYS) {
    return { kind: 'warning', message: 'Date is far in the future — double-check for entry errors.' };
  }

  return { kind: 'ok' };
}

/**
 * Returns true if all provided date strings pass strict validation
 * (kind !== 'error'). Used as a final gate before form submission.
 */
export function allDatesPassValidation(dates, currentYear = currentYearPT()) {
  for (const d of dates) {
    if (validateYearInRange(d, currentYear).kind === 'error') return false;
  }
  return true;
}

/**
 * Render-safe wrapper around date-fns format(parseISO(dateStr)).
 *
 * date-fns parseISO returns an Invalid Date on bad input (it does NOT throw),
 * and format() then throws RangeError on an Invalid Date. The common idiom
 * `dateStr ? format(parseISO(dateStr), fmt) : fallback` only guards against
 * falsy values — strings like "0", "2026-", "0026-99-99" pass the truthy
 * check and crash the render tree. safeFormat() validates before formatting.
 *
 * Usage: safeFormat(profile.start_date, "MMM d, yyyy", "—").
 *
 * Returns `fallback` when:
 *   - dateStr is null / undefined / empty string
 *   - parseISO produces an Invalid Date (any malformed input)
 *
 * Returns the formatted string only when parseISO yields a valid Date.
 */
export function safeFormat(dateStr, fmt = "MMM d, yyyy", fallback = "—") {
  if (!dateStr) return fallback;
  const d = parseISO(String(dateStr));
  return isValid(d) ? format(d, fmt) : fallback;
}
