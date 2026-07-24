import React, { useMemo } from "react";
import { AlertTriangle, X } from "lucide-react";
import { SEVERITY, ISSUE_TYPES, ISSUE_EXPLAIN, issueSort } from "@/lib/schedulingIssues";

// The one-click problem list the old scheduler carried, restored. Every detected
// issue is a row; rows are grouped by type and the groups are ordered by
// severity (blocking → payroll → coverage → advisory). Clicking a row calls
// onJump(issue) so the page can scroll the grid to the offending cell and flash
// it. A left colour bar encodes severity so the eye lands on the reds first.

const TONE_BAR = {
  red: "bg-red-500",
  amber: "bg-amber-500",
  blue: "bg-sky-500",
  slate: "bg-slate-400",
  purple: "bg-purple-500",
};
const TONE_TEXT = {
  red: "text-red-700",
  amber: "text-amber-700",
  blue: "text-sky-700",
  slate: "text-slate-600",
  purple: "text-purple-700",
};

export default function NeedsAttentionPanel({ issues = [], onJump, onClose, activeType, onFilterType }) {
  // Group by issue type, keeping each group internally severity/title sorted.
  const groups = useMemo(() => {
    const byType = new Map();
    for (const it of issues) {
      (byType.get(it.type) || byType.set(it.type, []).get(it.type)).push(it);
    }
    return Array.from(byType.entries())
      .map(([type, list]) => ({ type, list: list.slice().sort(issueSort), meta: ISSUE_TYPES[type] }))
      .sort((a, b) => {
        const ra = SEVERITY[a.meta?.severity]?.rank ?? 99;
        const rb = SEVERITY[b.meta?.severity]?.rank ?? 99;
        if (ra !== rb) return ra - rb;
        return (a.meta?.order ?? 99) - (b.meta?.order ?? 99);
      });
  }, [issues]);

  return (
    <div className="flex w-80 shrink-0 flex-col rounded-lg border border-border bg-card">
      <div className="flex items-center justify-between border-b border-border px-3 py-2">
        <div className="flex items-center gap-1.5 text-sm font-semibold">
          <AlertTriangle className="h-4 w-4 text-red-600" /> Needs attention
          <span className="ml-1 rounded bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground tabular-nums">
            {issues.length}
          </span>
        </div>
        {onClose && (
          <button type="button" onClick={onClose} aria-label="Close panel" className="rounded p-0.5 text-muted-foreground hover:bg-muted">
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {issues.length === 0 ? (
          <div className="px-2 py-6 text-center text-sm text-muted-foreground">
            Nothing flagged in this range. 🎉
          </div>
        ) : (
          groups.map((g) => {
            const tone = SEVERITY[g.meta?.severity]?.tone || "slate";
            const isActive = activeType === g.type;
            return (
              <div key={g.type} className="mb-3 last:mb-0">
                <button
                  type="button"
                  onClick={() => onFilterType?.(isActive ? null : g.type)}
                  aria-pressed={isActive}
                  // BUILD 6 — hover explains the flag (e.g. Long stretch).
                  title={ISSUE_EXPLAIN[g.type] || "Filter the board to this problem"}
                  className={[
                    "mb-1 flex w-full items-center gap-2 rounded px-1.5 py-1 text-left text-xs font-semibold uppercase tracking-wide",
                    isActive ? "bg-accent" : "hover:bg-accent/50",
                    TONE_TEXT[tone],
                  ].join(" ")}
                >
                  <span className={["h-2 w-2 rounded-full", TONE_BAR[tone]].join(" ")} />
                  {g.meta?.label || g.type}
                  <span className="ml-auto rounded bg-muted px-1.5 py-0.5 tabular-nums text-muted-foreground">{g.list.length}</span>
                </button>
                <ul className="space-y-1">
                  {g.list.map((it) => {
                    // The full, unclipped description — also the hover tooltip so the
                    // complete conflict (both homes + date) is always reachable.
                    const full = it.detail ? `${it.title} — ${it.detail}` : it.title;
                    return (
                      <li key={it.key}>
                        <button
                          type="button"
                          onClick={() => onJump?.(it)}
                          title={full}
                          className="flex w-full items-stretch gap-2 rounded border border-transparent bg-muted/50 text-left hover:border-border hover:bg-muted"
                        >
                          <span className={["w-1 shrink-0 self-stretch rounded-l", TONE_BAR[tone]].join(" ")} aria-hidden="true" />
                          <span className="min-w-0 flex-1 px-1.5 py-1.5">
                            {/* No truncation: rows wrap so the part naming the
                                conflicting home is never clipped. */}
                            <span className="block break-words text-sm font-medium">{it.title}</span>
                            {it.detail && (
                              <span className="block break-words text-xs text-muted-foreground">{it.detail}</span>
                            )}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
