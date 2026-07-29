// ============================================================================
// Pay-period orientation helper — "which period am I looking at, relative to
// today?" This is the single source of truth for the CURRENT / PREVIOUS / NEXT
// banner that sits on Payout Preview, Timesheets and Scheduling so a payroll
// close can never be run against the wrong window by accident.
//
// Classification is a pure date comparison against TODAY IN PACIFIC TIME
// (todayLA(), per CLAUDE.md rule 10 — never a UTC ISO slice):
//   • current  — today falls inside [period_start, period_end]
//   • previous — the whole period ended before today
//   • next     — the period starts after today (still in progress; NOT payable)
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

// Presentation metadata per orientation. Colours are deliberately distinct and
// theme-aware; NEXT carries a warning treatment + the "still in progress" copy
// so an in-progress window reads as un-payable at a glance.
export const PERIOD_KIND_META = {
  current: {
    key: "current",
    label: "CURRENT PAY PERIOD",
    sublabel: "This period contains today.",
    warning: false,
    // green
    banner:
      "bg-green-100 text-green-900 border-green-400 dark:bg-green-950/40 dark:text-green-200 dark:border-green-800",
    dot: "bg-green-500",
  },
  previous: {
    key: "previous",
    label: "PREVIOUS PAY PERIOD",
    sublabel: "This period has ended.",
    warning: false,
    // slate / neutral
    banner:
      "bg-slate-200 text-slate-800 border-slate-400 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-600",
    dot: "bg-slate-500",
  },
  next: {
    key: "next",
    label: "NEXT PAY PERIOD",
    sublabel: "This period is still in progress - not ready to pay.",
    warning: true,
    // amber / warning
    banner:
      "bg-amber-100 text-amber-900 border-amber-500 dark:bg-amber-950/40 dark:text-amber-200 dark:border-amber-700",
    dot: "bg-amber-500",
  },
};

export function periodKindMeta(kind) {
  return PERIOD_KIND_META[kind] || null;
}
