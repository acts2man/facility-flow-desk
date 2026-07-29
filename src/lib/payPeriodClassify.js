// ============================================================================
// Pay-period orientation helper — "which period am I looking at, relative to
// today?" This is the single source of truth for the CURRENT / PREVIOUS / NEXT
// banner that sits on Payout Preview, Timesheets and Scheduling so a payroll
// close can never be run against the wrong window by accident.
//
// Classification is a pure date comparison against TODAY IN PACIFIC TIME
// (todayLA(), per CLAUDE.md rule 10 — never a UTC ISO slice):
//   • current  — today falls inside [period_start, period_end] (still accruing)
//   • previous — the whole period ended before today (closed — the one you pay)
//   • next     — the period starts after today (has not started yet)
// The colour treatment (see PERIOD_KIND_META) encodes PAYABILITY, not calendar
// position: green = closed/ok-to-pay (PREVIOUS), amber warning = still accruing
// (CURRENT), grey = not started (NEXT).
// Biweekly cadence (anchor 2026-06-27) is owned by the DB's get_pay_period();
// this module only orients whatever period it is handed and never recomputes
// the cadence itself.
// ============================================================================
import { todayLA } from "@/lib/dateLA";

/**
 * Classify a pay period relative to today (Pacific).
 * @param {{period_start?: string, period_end?: string}} period
 * @param {string} [todayISO] override for tests; defaults to todayLA()
 * @returns {'current'|'previous'|'next'|null}
 */
export function classifyPeriod(period, todayISO = todayLA()) {
  const start = period?.period_start;
  const end = period?.period_end;
  if (!start || !end) return null;
  if (todayISO < start) return "next";
  if (todayISO > end) return "previous";
  return "current";
}

// Presentation metadata per orientation. Colours communicate PAYABILITY, not
// calendar position: in a biweekly close the period you pay is the CLOSED one,
// and the in-progress period must never be paid. So GREEN = "ok to pay" attaches
// to PREVIOUS (closed), the AMBER warning attaches to CURRENT (still accruing),
// and NEXT (not started) is neutral grey. The labels stay CURRENT / PREVIOUS /
// NEXT — only the colour + warning flag encode payability. (On 2026-07-29 the
// owner nearly paid CURRENT Jul 25-Aug 7, still accruing, instead of the closed
// PREVIOUS Jul 11-24 — this colouring is the guardrail against exactly that.)
export const PERIOD_KIND_META = {
  current: {
    key: "current",
    label: "CURRENT PAY PERIOD",
    sublabel: "Still accruing - not closed for payment.",
    warning: true,
    // amber / warning — in progress, not payable
    banner:
      "bg-amber-100 text-amber-900 border-amber-500 dark:bg-amber-950/40 dark:text-amber-200 dark:border-amber-700",
    dot: "bg-amber-500",
  },
  previous: {
    key: "previous",
    label: "PREVIOUS PAY PERIOD",
    sublabel: "Closed - this is normally the period you pay.",
    warning: false,
    // green — closed, ok to pay
    banner:
      "bg-green-100 text-green-900 border-green-400 dark:bg-green-950/40 dark:text-green-200 dark:border-green-800",
    dot: "bg-green-500",
  },
  next: {
    key: "next",
    label: "NEXT PAY PERIOD",
    sublabel: "Has not started yet.",
    warning: false,
    // slate / neutral — not started
    banner:
      "bg-slate-200 text-slate-800 border-slate-400 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-600",
    dot: "bg-slate-500",
  },
};

export function periodKindMeta(kind) {
  return PERIOD_KIND_META[kind] || null;
}
