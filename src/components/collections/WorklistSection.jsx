import React from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ChevronDown, ChevronRight, Check, AlertOctagon, Clock } from "lucide-react";

/**
 * WorklistSection — a collapsible band of the day's worklist with its count,
 * its money, a select-all-in-view checkbox and a mark-all-done control.
 *
 * "In view" means exactly this section's rows as currently rendered, not every
 * case in the database. A select-all that silently reaches past what the
 * operator can see is how a bulk update lands on cases nobody looked at. Mark
 * all done has the same scope, for the same reason.
 *
 * EMPHASIS IS MEANING, NOT DECORATION
 * `emphasis="strong"` is the broken-promise treatment: a heavy red border, a red
 * header band and a warning glyph. It is the loudest thing on the page and only
 * one section is entitled to it — somebody gave their word and it went unkept.
 * `emphasis="soft"` is the due-now treatment: amber, quieter than the red of
 * overdue, because those people are inside their grace period and are not late.
 * Everything else takes the default chrome.
 */

const EMPHASIS = {
  strong: {
    section: "border-2 border-red-300 shadow-sm",
    header: "bg-red-50 border-red-200",
    title: "text-red-900",
    note: "border-red-200 bg-red-50/60 text-red-900",
    Icon: AlertOctagon,
    iconClass: "text-red-600",
  },
  soft: {
    section: "border-amber-200",
    header: "bg-amber-50/70 border-amber-200",
    title: "text-amber-900",
    note: "border-amber-200 bg-amber-50/60 text-amber-900",
    Icon: Clock,
    iconClass: "text-amber-600",
  },
  default: {
    section: "",
    header: "bg-muted/40",
    title: "",
    note: "bg-muted/30 text-muted-foreground",
    Icon: null,
    iconClass: "",
  },
};

export default function WorklistSection({
  title,
  description,
  count,
  countTone = "default",
  /** Total money on the section's rows. Omit to hide the figure. */
  amount,
  /** "strong" (broken promise), "soft" (due now), or the default chrome. */
  emphasis = "default",
  /** One line of operator copy rendered inside the band, above the rows. */
  note = null,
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

  const skin = EMPHASIS[emphasis] || EMPHASIS.default;
  const { Icon } = skin;

  return (
    <section
      className={`rounded-md border overflow-hidden ${skin.section} ${muted ? "opacity-75" : ""}`}
    >
      <div className={`flex items-center gap-2 px-3 py-2 border-b ${skin.header}`}>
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
          {Icon && <Icon className={`w-4 h-4 shrink-0 ${skin.iconClass}`} aria-hidden="true" />}
          <span className={`text-sm font-semibold truncate ${skin.title}`}>{title}</span>
          <Badge className={`text-[10px] border-0 ${badgeClass}`}>{count}</Badge>
          {Number.isFinite(amount) && amount > 0 && (
            <span className="text-xs text-muted-foreground shrink-0">
              ${amount.toLocaleString("en-US", { maximumFractionDigits: 0 })}
            </span>
          )}
          {/* The header's own one-line explanation of what this section means.
              It is the answer to "why is this person in front of me", so it
              stays with the title rather than hiding behind a tooltip. */}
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
      {/* The description is hidden below md, so on a narrow screen the note is
          the only copy explaining the section — it is always rendered. */}
      {open && description && (
        <p className="px-3 pt-2 text-xs text-muted-foreground md:hidden">{description}</p>
      )}
      {open && note && (
        <p className={`px-3 py-2 text-xs border-b ${skin.note}`}>{note}</p>
      )}
      {open && <div>{children}</div>}
    </section>
  );
}
