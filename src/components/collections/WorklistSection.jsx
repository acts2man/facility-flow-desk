import React from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ChevronDown, ChevronRight, Check } from "lucide-react";

/**
 * WorklistSection — a collapsible band of the day's worklist with its count,
 * its money, a select-all-in-view checkbox and a mark-all-done control.
 *
 * "In view" means exactly this section's rows as currently rendered, not every
 * case in the database. A select-all that silently reaches past what the
 * operator can see is how a bulk update lands on cases nobody looked at. Mark
 * all done has the same scope, for the same reason.
 */
export default function WorklistSection({
  title,
  description,
  count,
  countTone = "default",
  /** Total money on the section's rows. Omit to hide the figure. */
  amount,
  open,
  onToggle,
  /** Omit to hide the section's select-all control (e.g. a section with no cases). */
  allSelected,
  someSelected,
  onSelectAll,
  /** Omit to hide "Mark all done" (e.g. the already-completed band). */
  onMarkAllDone,
  muted = false,
  children,
}) {
  const badgeClass =
    countTone === "danger"
      ? "bg-red-100 text-red-700"
      : countTone === "warning"
        ? "bg-amber-100 text-amber-800"
        : "bg-slate-100 text-slate-700";

  return (
    <section className={`rounded-md border overflow-hidden ${muted ? "opacity-75" : ""}`}>
      <div className="flex items-center gap-2 px-3 py-2 bg-muted/40 border-b">
        {onSelectAll && count > 0 && (
          <Checkbox
            checked={allSelected ? true : someSelected ? "indeterminate" : false}
            onCheckedChange={(v) => onSelectAll(v === true)}
            aria-label={`Select all ${count} in ${title}`}
          />
        )}
        <button
          type="button"
          onClick={onToggle}
          className="flex-1 flex items-center gap-2 text-left min-w-0"
          aria-expanded={open}
        >
          {open ? (
            <ChevronDown className="w-4 h-4 text-muted-foreground shrink-0" />
          ) : (
            <ChevronRight className="w-4 h-4 text-muted-foreground shrink-0" />
          )}
          <span className="text-sm font-semibold truncate">{title}</span>
          <Badge className={`text-[10px] border-0 ${badgeClass}`}>{count}</Badge>
          {Number.isFinite(amount) && amount > 0 && (
            <span className="text-xs text-muted-foreground shrink-0">
              ${amount.toLocaleString("en-US", { maximumFractionDigits: 0 })}
            </span>
          )}
          {description && (
            <span className="text-xs text-muted-foreground truncate hidden md:inline">{description}</span>
          )}
        </button>
        {onMarkAllDone && count > 0 && (
          <Button
            size="sm"
            variant="ghost"
            className="h-7 text-xs shrink-0"
            onClick={onMarkAllDone}
            title={`Mark all ${count} in ${title} done for today`}
          >
            <Check className="w-3.5 h-3.5 mr-1.5" />Mark all done
          </Button>
        )}
      </div>
      {open && <div>{children}</div>}
    </section>
  );
}
