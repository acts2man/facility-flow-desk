import React from "react";
import { GraduationCap, Ban } from "lucide-react";
import { SEVERITY, ISSUE_TYPES, ISSUE_EXPLAIN } from "@/lib/schedulingIssues";

// Compact, colour-coded issue banner that sits between the toolbar and the grid.
// It surfaces the per-issue-type counts for the current pay period as clickable
// pills so problems are visible without opening the Needs-attention panel:
//
//   RED    Double-booked · Inactive staff scheduled   (blocking)
//   AMBER  No pay rate · No email                      (payroll)
//   BLUE   Uncovered shift                             (coverage)
//   GREY   Long stretch                                (advisory)
//
// Each pill toggles the board filter to that issue type (same behaviour as the
// summary tiles and the panel's type headers). A pill whose count is 0 is
// hidden, so a clean period renders a clean (empty → absent) banner. Pills sit on
// one wrapping row and stay short, so the banner never pushes the grid down.

// Tone → soft pill styling. Kept theme-aware: a light tint + readable text in
// light mode, a low-alpha fill + lighter text in dark mode. The active pill adds
// a ring so the current filter reads at a glance.
const TONE_PILL = {
  red: "bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-300",
  amber: "bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300",
  blue: "bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300",
  slate: "bg-slate-200 text-slate-700 dark:bg-slate-500/25 dark:text-slate-200",
  purple: "bg-purple-100 text-purple-700 dark:bg-purple-500/15 dark:text-purple-300",
};
const TONE_DOT = {
  red: "bg-red-500",
  amber: "bg-amber-500",
  blue: "bg-sky-500",
  slate: "bg-slate-400",
  purple: "bg-purple-500",
};
const TONE_RING = {
  red: "ring-red-400 dark:ring-red-400/60",
  amber: "ring-amber-400 dark:ring-amber-400/60",
  blue: "ring-sky-400 dark:ring-sky-400/60",
  slate: "ring-slate-400 dark:ring-slate-400/60",
  purple: "ring-purple-400 dark:ring-purple-400/60",
};

// Ordered list of the issue types, following the registry's own display order
// (double-booked → inactive → no pay rate → no email → uncovered → long stretch).
const ORDERED_TYPES = Object.values(ISSUE_TYPES).sort((a, b) => a.order - b.order);

export default function IssueBanner({ counts = {}, activeType, onFilterType, trainee, cancelledExcluded = 0 }) {
  const pills = ORDERED_TYPES
    .map((meta) => ({ meta, count: counts[meta.type] || 0 }))
    .filter((p) => p.count > 0);

  // The Trainee chip sits alongside the issue pills but is NOT an issue — it's an
  // operational marker, so it carries its own orange styling and count of
  // trainee-flagged shifts in the visible window. Hidden at zero, like the others.
  const showTrainee = !!(trainee && trainee.count > 0);

  // Clean period AND no trainees AND nothing excluded → clean banner: render
  // nothing so the grid isn't pushed down.
  if (pills.length === 0 && !showTrainee && !cancelledExcluded) return null;

  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Issue summary">
      {pills.map(({ meta, count }) => {
        const tone = SEVERITY[meta.severity]?.tone || "slate";
        const isActive = activeType === meta.type;
        return (
          <button
            key={meta.type}
            type="button"
            onClick={() => onFilterType?.(meta.type)}
            aria-pressed={isActive}
            // BUILD 6 — hover explains what each flag means (e.g. Long stretch =
            // "Scheduled 14 or more days in a row without a day off").
            title={`${ISSUE_EXPLAIN[meta.type] || meta.label} — click to filter the board to it`}
            className={[
              "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium transition-shadow",
              TONE_PILL[tone],
              isActive ? `ring-2 ring-offset-1 ring-offset-background ${TONE_RING[tone]}` : "",
            ].join(" ")}
          >
            <span className={["h-1.5 w-1.5 shrink-0 rounded-full", TONE_DOT[tone]].join(" ")} aria-hidden="true" />
            <span>{meta.label}</span>
            <span className="tabular-nums font-semibold">({count})</span>
          </button>
        );
      })}
      {/* Say why the numbers are what they are. A tile that silently drops from
          60 to 1 reads as a bug; one that says how many cancelled shifts are not
          counted reads as an answer. Not a filter — a statement of fact. */}
      {cancelledExcluded > 0 && (
        <span
          title="A cancelled shift is not work: it needs no caregiver, no timesheet link and no coverage, so it is excluded from every issue count, from Needs attention and from Coverage %. Cancelled shifts still show on the board, with their note."
          className="inline-flex items-center gap-1.5 rounded-full bg-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 dark:bg-slate-500/25 dark:text-slate-200"
        >
          <Ban className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            {cancelledExcluded} cancelled shift{cancelledExcluded === 1 ? "" : "s"} not counted
          </span>
        </span>
      )}
      {showTrainee && (
        <button
          type="button"
          onClick={() => trainee.onToggle?.()}
          aria-pressed={!!trainee.active}
          title="Shifts marked as trainee in this window — click to filter the board to them"
          className={[
            "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium transition-shadow",
            "bg-orange-100 text-orange-700 dark:bg-orange-500/15 dark:text-orange-300",
            trainee.active ? "ring-2 ring-offset-1 ring-offset-background ring-orange-400 dark:ring-orange-400/60" : "",
          ].join(" ")}
        >
          <GraduationCap className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>Trainee</span>
          <span className="tabular-nums font-semibold">({trainee.count})</span>
        </button>
      )}
    </div>
  );
}
