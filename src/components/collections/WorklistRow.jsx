import React from "react";
import { format, parseISO } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { ChevronDown, ChevronRight, CalendarClock } from "lucide-react";
import { agingBucketBadgeClass, agingBucketLabel } from "@/lib/collectionsAging";
import WorklistRowDetail from "./WorklistRowDetail";

/**
 * WorklistRow — one case in "Today in collections".
 *
 * The collapsed row answers "should I pick this up, and how urgent is it";
 * expanding answers "what do I say". Nothing here navigates away.
 *
 * AGING BADGES ARE CONDITIONAL. `item.agesByDueDate` comes from the track's
 * `collections_cadence.age_by_due_date` — false for MasterCare, where a
 * 0-30/31-60/61-90 bucket is a category error (MasterCare is a weekly batch, not
 * an aging ladder). Those rows show days-since-last-follow-up instead. Read the
 * flag, never the track name.
 */
function fmtDate(v) {
  if (!v) return null;
  try { return format(parseISO(String(v).slice(0, 10)), "MMM d"); } catch { return String(v); }
}

const PRIORITY_BADGE = {
  low: "bg-gray-100 text-gray-700",
  medium: "bg-blue-100 text-blue-700",
  high: "bg-orange-100 text-orange-700",
  critical: "bg-red-100 text-red-700 font-bold",
};

/** The 7/3/1 pre-due ladder, with the rung we have reached lit up. */
function PreDueLadder({ preDue }) {
  if (!preDue?.rungs?.length) return null;
  return (
    <span className="inline-flex items-center gap-1">
      {preDue.rungs.map((r) => {
        const reached = preDue.active && preDue.daysUntilDue !== null && preDue.daysUntilDue <= r;
        const isCurrent = preDue.rung === r;
        return (
          <span
            key={r}
            title={`${r} days before due`}
            className={`inline-flex h-4 min-w-[1.1rem] items-center justify-center rounded px-1 text-[10px] font-medium border ${
              isCurrent
                ? "bg-amber-100 text-amber-900 border-amber-300"
                : reached
                  ? "bg-amber-50 text-amber-700 border-amber-200"
                  : "bg-muted text-muted-foreground border-transparent"
            }`}
          >
            {r}
          </span>
        );
      })}
    </span>
  );
}

export default function WorklistRow({
  item,
  residentName,
  payerName,
  selected,
  expanded,
  onToggleSelect,
  onToggleExpand,
  onAction,
  today,
}) {
  const c = item.collectionCase;
  const overdueByCadence = item.cadenceDue;

  return (
    <div className={`border-b last:border-b-0 ${selected ? "bg-primary/5" : ""}`}>
      <div className="flex items-start gap-3 px-3 py-2.5">
        <div className="pt-0.5 shrink-0">
          <Checkbox
            checked={selected}
            aria-label={`Select ${residentName}`}
            // Selection is owned by the parent (one Set for the whole list), so
            // the click event — not onCheckedChange — is the handler: it is the
            // only one carrying shiftKey, which is what makes range-select work.
            // Suppressing the default on a shift-mousedown stops the browser
            // painting a text selection across the rows being ranged over.
            onMouseDown={(e) => { if (e.shiftKey) e.preventDefault(); }}
            onClick={(e) => onToggleSelect(item.id, e)}
            onCheckedChange={() => {}}
          />
        </div>

        <button
          type="button"
          onClick={() => onToggleExpand(item.id)}
          className="flex-1 min-w-0 text-left"
          aria-expanded={expanded}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 min-w-0">
              {expanded ? (
                <ChevronDown className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
              )}
              <span className="text-sm font-medium truncate">{residentName}</span>
              {payerName && (
                <span className="text-xs text-muted-foreground truncate hidden sm:inline">· {payerName}</span>
              )}
            </span>
            <span className="text-sm font-semibold shrink-0">
              ${(item.balanceDue || 0).toLocaleString("en-US", { minimumFractionDigits: 2 })}
            </span>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap mt-1">
            {/* Why this row is here today. */}
            {overdueByCadence ? (
              <Badge
                variant="outline"
                className={`text-[10px] gap-1 ${
                  item.cadenceSource === "manual"
                    ? "bg-blue-50 text-blue-700 border-blue-200"
                    : "bg-red-50 text-red-700 border-red-200"
                }`}
              >
                <CalendarClock className="w-3 h-3" />
                {item.cadenceSource === "manual" ? "Follow-up due" : "Cadence due"} {fmtDate(item.cadenceDate)}
              </Badge>
            ) : item.preDue?.active ? (
              <Badge variant="outline" className="text-[10px] bg-amber-50 text-amber-800 border-amber-200">
                Due in {item.preDue.daysUntilDue}d
              </Badge>
            ) : item.cadenceDate ? (
              <Badge variant="outline" className="text-[10px] bg-slate-50 text-slate-600 border-slate-200">
                Next {fmtDate(item.cadenceDate)}
              </Badge>
            ) : null}

            {/* Only where the pre-due ladder is actually the reason the row is
                here. Greyed-out 7/3/1 pips on a 90-day-overdue case are noise. */}
            {item.preDue?.active && <PreDueLadder preDue={item.preDue} />}

            {/* Aging only where the track is actually aged by due date. */}
            {item.agesByDueDate && c.aging_bucket && (
              <Badge variant="outline" className={`text-[10px] ${agingBucketBadgeClass(c.aging_bucket)}`}>
                {agingBucketLabel(c.aging_bucket)}
              </Badge>
            )}
            {!item.agesByDueDate && (
              <span className="text-[10px] text-muted-foreground">
                {item.daysSinceLastContact === null
                  ? "never followed up"
                  : `${item.daysSinceLastContact}d since follow-up`}
              </span>
            )}

            {c.priority && c.priority !== "medium" && (
              <Badge className={`text-[10px] border-0 ${PRIORITY_BADGE[c.priority] || "bg-gray-100"}`}>
                {c.priority}
              </Badge>
            )}
            {item.brokenPTP && (
              <Badge className="text-[10px] border-0 bg-red-100 text-red-700">Broken PTP</Badge>
            )}
            {item.trackFallback && (
              <Badge variant="outline" className="text-[10px] bg-slate-100 text-slate-600 border-slate-200">
                Track not set
              </Badge>
            )}
          </div>

          <div className="flex items-center justify-between text-[11px] text-muted-foreground mt-0.5">
            <span className={item.lastAttemptDate ? "" : "text-red-600 font-medium"}>
              {item.lastAttemptDate
                ? item.lastAttemptDate === today
                  ? "Contacted today"
                  : `Last contact ${fmtDate(item.lastAttemptDate)}`
                : "Never contacted"}
            </span>
            <span>
              {item.openInvoiceCount} open invoice{item.openInvoiceCount === 1 ? "" : "s"}
            </span>
          </div>
        </button>
      </div>

      {expanded && (
        <WorklistRowDetail item={item} residentName={residentName} onAction={onAction} />
      )}
    </div>
  );
}
