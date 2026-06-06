import { addDays, parseISO, endOfMonth } from "date-fns";

/**
 * Compute next_invoice_date for a new billing profile.
 *
 * Uses TODAY (activation date) as the reference point for determining which
 * half of the month we're in — NOT move-in date. This matches exactly how the
 * catch-up automation (triggerCatchUpOnProfileCreate / sweepMissedAdmissionInvoices)
 * calculates next_invoice_date after the fact.
 *
 * NOTE: For new callers in the Add Profile / billing-profile UI flow, prefer
 * `computeNextInvoiceDateFromStart()` in `src/lib/billingProfileDefaults.js`,
 * which anchors to the profile's billing start_date instead of today. That
 * gives correct results for backdated admissions. This helper remains in
 * place because the catch-up automations above depend on today-anchored
 * semantics — do not change those without coordinating with the catch-up
 * functions.
 *
 * Schedules:
 *   admission_date_anchored (Kaiser): move_in_date + billing_period_days
 *   15th_and_last (MC Recup, MC LT):
 *     day 1–15  → 15th of current month
 *     day 16–31 → last day of current month
 *   20th_of_month (Private Pay):
 *     before 20th → 20th of current month
 *     on/after 20th → 20th of next month
 *   last_day_of_month: last day of current month
 *   15th_of_month:
 *     before 15th → 15th of current month
 *     on/after → 15th of next month
 *   1st_of_month: 1st of next month
 */
export function computeNextInvoiceDate(moveInDateStr, alias) {
  const schedule = alias?.invoice_schedule || "1st_of_month";

  // Kaiser / admission-anchored: always based on move-in date
  if (schedule === "admission_date_anchored") {
    const moveIn = parseISO(moveInDateStr);
    return addDays(moveIn, alias?.billing_period_days || 30).toISOString().split('T')[0];
  }

  // All other schedules use TODAY as the reference
  const today = new Date();
  const todayDay = today.getDate();
  const year = today.getFullYear();
  const month = today.getMonth(); // 0-indexed
  const lastDayOfCurrentMonth = new Date(year, month + 1, 0).getDate();

  const pad = (n) => String(n).padStart(2, "0");
  const monthStr = pad(month + 1);

  if (schedule === "last_day_of_month") {
    return `${year}-${monthStr}-${pad(lastDayOfCurrentMonth)}`;
  }

  if (schedule === "15th_and_last") {
    // day 1–15 → next = 15th of current month
    // day 16–end → next = last day of current month
    if (todayDay <= 15) {
      return `${year}-${monthStr}-15`;
    } else {
      return `${year}-${monthStr}-${pad(lastDayOfCurrentMonth)}`;
    }
  }

  if (schedule === "20th_of_month") {
    // before 20th → 20th of current month
    // on or after 20th → 20th of next month
    if (todayDay < 20) {
      return `${year}-${monthStr}-20`;
    } else {
      const nm = month === 11 ? 0 : month + 1;
      const ny = month === 11 ? year + 1 : year;
      return `${ny}-${pad(nm + 1)}-20`;
    }
  }

  if (schedule === "15th_of_month") {
    if (todayDay < 15) {
      return `${year}-${monthStr}-15`;
    } else {
      const nm = month === 11 ? 0 : month + 1;
      const ny = month === 11 ? year + 1 : year;
      return `${ny}-${pad(nm + 1)}-15`;
    }
  }

  if (schedule === "1st_of_month") {
    const nm = month === 11 ? 0 : month + 1;
    const ny = month === 11 ? year + 1 : year;
    return `${ny}-${pad(nm + 1)}-01`;
  }

  // Fallback: last day of current month
  return `${year}-${monthStr}-${pad(lastDayOfCurrentMonth)}`;
}