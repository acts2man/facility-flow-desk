import React from "react";
import { Gauge, CalendarX, AlertTriangle, UserCheck, Users } from "lucide-react";

// Four at-a-glance tiles across the top of the board (restores the retired
// scheduler's summary strip). Each tile is a button that sets the board filter
// so a scheduler can jump straight from "12 uncovered" to only the uncovered
// cells. The active tile is ringed so the current filter is always obvious.
//
// `filter` is the page's active board filter; `onPick(kind)` toggles it.
//   coverage      → clears the filter (whole-board overview)
//   uncovered     → only uncovered cells
//   double_booked → only cells where one caregiver is at two homes at OVERLAPPING
//                   times. It sits beside Uncovered because it is the same kind of
//                   exposure seen from the other side: an uncovered day is a home
//                   with nobody in it, a double-booked day is a home that believes
//                   it is covered and is not. Folded into the general "Issues"
//                   total it was invisible — 60 of them sat unremarked on
//                   8/22–9/4 — so it gets its own count that reads without
//                   running a query, and clicking it filters the board to them.
//                   A legitimate split day (non-overlapping hours) is never here.
//   issues        → only cells with a non-coverage problem
//   available     → opens the Available-staff rail (those staff aren't on the board)
function Tile({ icon: Icon, label, value, sub, tone, active, onClick }) {
  const tones = {
    ok: "text-emerald-600",
    blue: "text-sky-600",
    red: "text-red-600",
    slate: "text-slate-600",
  };
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={[
        "flex min-w-0 flex-1 items-center gap-3 rounded-lg border bg-card p-3 text-left transition-colors",
        active ? "border-primary ring-1 ring-primary" : "border-border hover:bg-accent/50",
      ].join(" ")}
    >
      <span className={["shrink-0 rounded-md bg-muted p-2", tones[tone] || ""].join(" ")}>
        <Icon className="h-5 w-5" />
      </span>
      <span className="min-w-0">
        <span className="block text-2xl font-semibold leading-none tabular-nums">{value}</span>
        <span className="block truncate text-xs font-medium text-muted-foreground">{label}</span>
        {sub && <span className="block truncate text-[11px] text-muted-foreground/80">{sub}</span>}
      </span>
    </button>
  );
}

export default function SummaryTiles({ summary, filter, onPick }) {
  const s = summary || {};
  return (
    <div className="flex flex-wrap gap-2">
      <Tile
        icon={Gauge}
        label="Coverage"
        value={s.coveragePct == null ? "—" : `${s.coveragePct}%`}
        sub={s.totalHomeDays ? `${s.coveredHomeDays}/${s.totalHomeDays} home-days` : undefined}
        tone="ok"
        active={filter == null}
        onClick={() => onPick(null)}
      />
      <Tile
        icon={CalendarX}
        label="Uncovered shifts"
        value={s.uncoveredCount ?? 0}
        sub="Homes with no caregiver"
        tone="blue"
        active={filter === "uncovered"}
        onClick={() => onPick("uncovered")}
      />
      <Tile
        icon={Users}
        label="Double-booked"
        value={s.doubleBookedCount ?? 0}
        sub="One caregiver, two homes, same hours"
        tone="red"
        active={filter === "double_booked"}
        onClick={() => onPick("double_booked")}
      />
      <Tile
        icon={AlertTriangle}
        label="Issues"
        value={s.issuesCount ?? 0}
        sub="Blocking · payroll · advisory"
        tone="red"
        active={filter === "issues"}
        onClick={() => onPick("issues")}
      />
      <Tile
        icon={UserCheck}
        label="Available staff"
        value={s.availableCount ?? 0}
        sub="Active, unscheduled this range"
        tone="slate"
        active={filter === "available"}
        onClick={() => onPick("available")}
      />
    </div>
  );
}
