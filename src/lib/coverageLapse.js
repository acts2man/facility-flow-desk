// Pure rules for the coverage-lapse 30-day clock (owner decisions 2026-10-28).
// The database is the source of truth (coverage_lapse_sync in
// supabase/migrations/20261216051500_coverage_lapse_notice_tasks.sql):
//   - the clock runs from notice_received_date, not the lapse start date;
//   - on notice + 30 days accounting gets a task to pause MasterCare billing;
//   - billing is never paused automatically.
// These helpers only draw that on screen. coverageLapse.test.js pins the 30.

import { todayLA } from "@/lib/dateLA";

export const LAPSE_PAUSE_DAYS = 30;

const ISO = /^\d{4}-\d{2}-\d{2}$/;

function toUtcDate(iso) {
  if (!iso || !ISO.test(String(iso).slice(0, 10))) return null;
  const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

/** 'YYYY-MM-DD' of notice + 30 days, or null. */
export function lapseDay30Date(noticeIso) {
  const d = toUtcDate(noticeIso);
  if (!d) return null;
  d.setUTCDate(d.getUTCDate() + LAPSE_PAUSE_DAYS);
  return d.toISOString().slice(0, 10);
}

/** Whole days from the notice to `today` (Pacific), never below 0; null without a notice. */
export function lapseDayNumber(noticeIso, today = todayLA()) {
  const n = toUtcDate(noticeIso);
  const t = toUtcDate(today);
  if (!n || !t) return null;
  return Math.max(0, Math.round((t - n) / 86400000));
}

/** "Dec 16, 2026" for a 'YYYY-MM-DD' date, or "" when blank. */
export function formatLapseDate(iso) {
  const d = toUtcDate(iso);
  if (!d) return "";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/**
 * One line for the Insurance tab banner and the weekly list badge.
 * lapse: a coverage_lapse_event row.
 */
export function lapseClockText(lapse, today = todayLA()) {
  if (!lapse) return "";
  if (lapse.paused_billing) {
    const when = lapse.billing_paused_at ? ` on ${formatLapseDate(String(lapse.billing_paused_at).slice(0, 10))}` : "";
    return `MasterCare billing paused${when}.`;
  }
  if (!lapse.notice_received_date) {
    return "Notice date missing: the 30-day clock has not started. Billing is not paused.";
  }
  const day = lapseDayNumber(lapse.notice_received_date, today);
  const due = lapseDay30Date(lapse.notice_received_date);
  if (day >= LAPSE_PAUSE_DAYS) {
    return `Day ${day} since the notice (${formatLapseDate(lapse.notice_received_date)}). Accounting has the task to pause billing. Billing is not paused yet.`;
  }
  return `Day ${day} of ${LAPSE_PAUSE_DAYS} since the notice (${formatLapseDate(lapse.notice_received_date)}). Billing pause task goes to accounting on ${formatLapseDate(due)}.`;
}
