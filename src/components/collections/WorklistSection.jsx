import React from "react";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { ChevronDown, ChevronRight } from "lucide-react";

/**
 * WorklistSection — a collapsible band of the day's worklist with its count
 * badge and a select-all-in-view checkbox.
 *
 * "In view" means exactly this section's rows as currently rendered, not every
 * case in the database. A select-all that silently reaches past what the
 * operator can see is how a bulk update lands on cases nobody looked at.
 */
export default function WorklistSection({
  title,
  description,
  count,
  countTone = "default",
  open,
  onToggle,
  /** Omit to hide the section's select-all control (e.g. an empty section). */
  allSelected,
  someSelected,
  onSelectAll,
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
          {description && (
            <span className="text-xs text-muted-foreground truncate hidden md:inline">{description}</span>
          )}
        </button>
      </div>
      {open && <div>{children}</div>}
    </section>
  );
}
