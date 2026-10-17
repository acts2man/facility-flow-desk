import React from "react";
import { Check } from "lucide-react";
import { stagesFor, stageIndex } from "@/lib/licensingItems";

/**
 * Stage tracker for ONE kind's stage list (STAGES_BY_KIND). Each step shows
 * the date it was last reached (from licensing_stage_event — stages can move
 * backward, so "last" wins). Clicking a step filters the Updates timeline to
 * updates written under that stage; "All" clears it.
 */
export default function StageTracker({ kind, stage, events = [], selected = "all", onSelect }) {
  const stages = stagesFor(kind);
  const current = stageIndex(kind, stage);
  const reachedOn = {};
  for (const e of events) reachedOn[e.stage] = e.reached_on; // events are oldest-first → last wins
  return (
    <div className="space-y-2">
      <ol className="grid grid-cols-3 sm:grid-cols-6 gap-1 sm:gap-2">
        {stages.map((s, i) => {
          const done = i < current;
          const isCurrent = i === current;
          const isSelected = selected === s.value;
          return (
            <li key={s.value}>
              <button
                type="button"
                onClick={() => onSelect?.(isSelected ? "all" : s.value)}
                className={`w-full h-full text-left rounded-md border px-1.5 py-2 sm:px-3 transition-colors ${
                  isSelected ? "ring-2 ring-primary" : ""
                } ${isCurrent ? "bg-primary text-primary-foreground border-primary" : done ? "bg-primary/10 border-primary/30" : "bg-muted/40"}`}
                aria-pressed={isSelected}
                title={`Show updates written under ${s.label}`}
              >
                <span className="flex items-center gap-1 text-[11px] sm:text-sm font-medium leading-tight">
                  {done && <Check className="w-3.5 h-3.5 shrink-0" />}
                  <span className="break-words">{s.label}</span>
                </span>
                <span className={`block text-[10px] sm:text-xs mt-0.5 ${isCurrent ? "opacity-90" : "text-muted-foreground"}`}>
                  {reachedOn[s.value] || "—"}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span>Updates shown:</span>
        <button type="button" onClick={() => onSelect?.("all")}
          className={`underline-offset-2 ${selected === "all" ? "font-semibold text-foreground" : "hover:underline"}`}>
          All
        </button>
        {selected !== "all" && <span>· {stages.find((s) => s.value === selected)?.label}</span>}
      </div>
    </div>
  );
}
