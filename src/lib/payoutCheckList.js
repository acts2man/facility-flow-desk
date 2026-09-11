// Client side of the "checks to cut" send — the manual, payroll-gated trigger
// and the small reads the payout screen needs to flag a holiday payout and a
// schedule that is running out.
//
// The send invokes the send-payout-check-list edge function DIRECTLY as the
// signed-in user: supabase.functions.invoke attaches their access token, and the
// function requires a payroll role (app_manager / executive_director /
// office_manager). The server-only cron_token is NEVER sent from the browser —
// the scheduled path is the cron's alone.

import { supabase } from "@/lib/supabaseClient";
import { federalBankingHolidayName, payScheduleRunningOut } from "@/lib/federalHolidays";

/**
 * Generate and send (or dry-run) the checks-to-cut list for one pay period.
 * @param {object} o
 * @param {string} o.periodStart  YYYY-MM-DD
 * @param {string} o.periodEnd    YYYY-MM-DD
 * @param {'accounting'|'self'} [o.recipient='accounting']  'self' sends to the operator's own inbox for a safe test
 * @param {boolean} [o.forceReal=false]  override email_sandbox for a real send to the seat
 * @param {boolean} [o.dryRun=false]     build everything, send nothing, return the preview
 * @returns the edge function's result JSON (throws on transport/permission error)
 */
export async function sendPayoutCheckList({ periodStart, periodEnd, recipient = "accounting", forceReal = false, dryRun = false }) {
  if (!periodStart || !periodEnd) throw new Error("A pay period is required.");
  const { data, error } = await supabase.functions.invoke("send-payout-check-list", {
    body: {
      mode: "manual",
      period_start: periodStart,
      period_end: periodEnd,
      recipient,
      force_real: forceReal === true,
      dry_run: dryRun === true,
    },
  });
  if (error) {
    const e = new Error(error.message || "Could not send the checks-to-cut list.");
    e.code = "SEND_CHECK_LIST_FAILED";
    throw e;
  }
  if (data && data.ok === false) {
    const e = new Error(data.error || "Could not send the checks-to-cut list.");
    e.code = "SEND_CHECK_LIST_FAILED";
    throw e;
  }
  return data;
}

/**
 * The one result entry for the single period a manual send targets — the edge
 * function returns an array (it can process several on the scheduled path).
 */
export function firstResult(data) {
  return Array.isArray(data?.results) ? data.results[0] : null;
}

/**
 * Read a period's pay_date + whether it lands on a federal banking holiday, and
 * whether the loaded schedule is running out. One small query, enhancement-only:
 * any failure returns nulls and the screen simply shows no flags.
 */
export async function getPayoutScheduleFlags(periodStart) {
  const out = { payDate: null, holiday: null, lastPayDate: null, scheduleRunningOut: false };
  try {
    if (periodStart) {
      const { data } = await supabase
        .from("pay_period").select("pay_date").eq("period_start", periodStart).limit(1);
      out.payDate = data?.[0]?.pay_date ?? null;
      out.holiday = out.payDate ? federalBankingHolidayName(out.payDate) : null;
    }
    const { data: last } = await supabase
      .from("pay_period").select("pay_date").order("pay_date", { ascending: false }).limit(1);
    out.lastPayDate = last?.[0]?.pay_date ?? null;
    const todayISO = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit",
    }).format(new Date());
    out.scheduleRunningOut = payScheduleRunningOut(out.lastPayDate, todayISO);
  } catch (_) { /* enhancement-only */ }
  return out;
}
