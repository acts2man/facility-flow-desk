import React from "react";
import { format, parseISO } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ChevronDown, ChevronRight, Check, Undo2 } from "lucide-react";
import { agingBucketBadgeClass, agingBucketLabel } from "@/lib/collectionsAging";
import WorklistRowDetail from "./WorklistRowDetail";

/**
 * WorklistRow — one `collections_worklist_item` row for one resident.
 *
 * The row says what the DATABASE said. `reason_detail` is printed verbatim —
 * "14 days past due", "Never contacted", "Hand-delivered - due in 3 days" —
 * because the sweep already worked out why this row is on today's list and
 * paraphrasing it on the client is how the two rules drifted apart last time.
 *
 * The collapsed row answers "should I pick this up, and how urgent is it";
 * expanding answers "what do I say". Nothing here navigates away.
 *
 * TWO CONTROLS, TWO MEANINGS
 *   Left checkbox  — SELECTION, for the bulk update. Only rows carrying a
 *                    collection case can be selected: the bulk dialog writes a
 *                    collection_effort, which needs a case.
 *   Right "Done"   — COMPLETION. Writes status='done' on this worklist row and
 *                    is what the progress bar counts. Reversible, because a
 *                    mis-click that could not be undone would strand the row.
 *
 * AGING BADGES ARE CONDITIONAL. `item.agesByDueDate` comes from the track's
 * `collections_cadence.age_by_due_date` — false for MasterCare, where a
 * 0-30/31-60/61-90 bucket is a category error. Read the flag, never the track.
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

/** Past-due rows read red; pre-due (negative offset) rows read amber. */
function reasonBadgeClass(item) {
  if (item.section === "due_soon") return "bg-amber-50 text-amber-800 border-amber-200";
  if (item.section === "overdue") return "bg-red-50 text-red-700 border-red-200";
  return "bg-slate-50 text-slate-700 border-slate-200";
}

export default function WorklistRow({
  item,
  selected,
  expanded,
  onToggleSelect,
  onToggleExpand,
  onAction,
  onToggleDone,
  today,
}) {
  const done = item.isDone;
  const selectable = !!item.caseId;

  return (
    <div
      className={`border-b last:border-b-0 ${selected ? "bg-primary/5" : ""} ${
        done ? "opacity-60" : ""
      }`}
    >
      <div className="flex items-start gap-3 px-3 py-2.5">
        <div className="pt-0.5 shrink-0">
          <Checkbox
            checked={selected}
            disabled={!selectable}
            aria-label={`Select ${item.residentName}`}
            title={
              selectable
                ? undefined
                : "No open collection case behind this row — nothing for a bulk update to write to."
            }
            // Selection is owned by the parent (one Set for the whole list), so
            // the click event — not onCheckedChange — is the handler: it is the
            // only one carrying shiftKey, which is what makes range-select work.
            // Suppressing the default on a shift-mousedown stops the browser
            // painting a text selection across the rows being ranged over.
            onMouseDown={(e) => { if (e.shiftKey) e.preventDefault(); }}
            onClick={(e) => { if (selectable) onToggleSelect(item.id, e); }}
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
              <span className={`text-sm font-medium truncate ${done ? "line-through" : ""}`}>
                {item.residentName}
              </span>
              {item.payerName && (
                <span className="text-xs text-muted-foreground truncate hidden sm:inline">
                  · {item.payerName}
                </span>
              )}
            </span>
            <span className="text-sm font-semibold shrink-0">
              ${(item.amount || 0).toLocaleString("en-US", { minimumFractionDigits: 2 })}
            </span>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap mt-1">
            {/* Why this row is here today — the sweep's own words. */}
            {item.reasonDetail && (
              <Badge variant="outline" className={`text-[10px] ${reasonBadgeClass(item)}`}>
                {item.reasonDetail}
              </Badge>
            )}

            {/* Which ladder it came off, by its cadence label. */}
            <Badge variant="outline" className="text-[10px] bg-slate-50 text-slate-600 border-slate-200">
              {item.trackLabel}
            </Badge>

            {/* Aging only where the track is actually aged by due date. */}
            {item.agesByDueDate && item.agingBucket && (
              <Badge variant="outline" className={`text-[10px] ${agingBucketBadgeClass(item.agingBucket)}`}>
                {agingBucketLabel(item.agingBucket)}
              </Badge>
            )}
            {!item.agesByDueDate && (
              <span className="text-[10px] text-muted-foreground">
                {item.daysSinceLastContact === null
                  ? "never followed up"
                  : `${item.daysSinceLastContact}d since follow-up`}
              </span>
            )}

            {item.priority && item.priority !== "medium" && (
              <Badge className={`text-[10px] border-0 ${PRIORITY_BADGE[item.priority] || "bg-gray-100"}`}>
                {item.priority}
              </Badge>
            )}
            {item.brokenPTP && (
              <Badge className="text-[10px] border-0 bg-red-100 text-red-700">Broken PTP</Badge>
            )}
            {!item.caseId && (
              <Badge variant="outline" className="text-[10px] bg-slate-100 text-slate-600 border-slate-200">
                No open case
              </Badge>
            )}
          </div>

          <div className="flex items-center justify-between text-[11px] text-muted-foreground mt-0.5">
            <span className={item.lastAttemptDate || !item.caseId ? "" : "text-red-600 font-medium"}>
              {!item.caseId
                ? item.invoice?.number
                  ? `Invoice ${item.invoice.number}`
                  : "Invoice only"
                : item.lastAttemptDate
                  ? item.lastAttemptDate === today
                    ? "Contacted today"
                    : `Last contact ${fmtDate(item.lastAttemptDate)}`
                  : "Never contacted"}
            </span>
            {done && item.completedAt && <span>Done {fmtDate(item.completedAt)}</span>}
          </div>
        </button>

        {/* Completion — what the progress bar counts. */}
        <div className="pt-0.5 shrink-0">
          <Button
            size="sm"
            variant={done ? "ghost" : "outline"}
            className="h-7 text-xs"
            onClick={() => onToggleDone?.(item)}
            aria-pressed={done}
            title={done ? "Reopen this item" : "Mark this item done for today"}
          >
            {done ? (
              <><Undo2 className="w-3 h-3 mr-1.5" />Reopen</>
            ) : (
              <><Check className="w-3 h-3 mr-1.5" />Done</>
            )}
          </Button>
        </div>
      </div>

      {expanded && <WorklistRowDetail item={item} onAction={onAction} />}
    </div>
  );
}
