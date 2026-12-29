import React from "react";
import { Badge } from "@/components/ui/badge";

/**
 * Lead name bar that stays pinned to the top of the lead page at all times (Troy, 2026-12-28: "I need to know who
 * I'm looking at the whole time"). Sticky inside Layout's scroll container (`<main overflow-y-auto p-6>`), so it
 * sits under the app nav; `-top-6` / `max-md:-top-4` cancel main's padding, as in ResidentStickyHeader.
 * z-20 keeps it under dialogs and dropdowns (z-50).
 */
export default function LeadStickyHeader({ lead, stage }) {
  if (!lead) return null;
  const name = [lead.first_name, lead.last_name].filter(Boolean).join(" ") || "Lead";
  return (
    <div
      data-testid="lead-sticky-header"
      className="sticky -top-6 max-md:-top-4 z-20 -mx-6 px-6 max-md:-mx-4 max-md:px-4 -mt-6 max-md:-mt-4 mb-4 h-12 flex items-center gap-3 border-b border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80 shadow-sm print:hidden"
    >
      <span className="text-base font-semibold text-foreground truncate">{name}</span>
      {stage && <Badge className={`text-xs ${stage.color} border-0 shrink-0`}>{stage.label}</Badge>}
      {lead.assigned_agent && (
        <span className="text-xs text-muted-foreground truncate max-sm:hidden">Senior Advisor: {lead.assigned_agent}</span>
      )}
    </div>
  );
}
