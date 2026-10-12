import React from "react";
import { useQuery } from "@tanstack/react-query";
import { todayLA } from "@/lib/dateLA";
import { holdSummary, isHoldOverdue, isHoldShown, otherHolders, leadName, TENTATIVE_STYLE } from "@/lib/tentativeHold";
import { fetchHoldLeads, HOLD_LEADS_QUERY_KEY } from "@/lib/tentativeHoldData";

/**
 * Read-only "Tentative hold" row on the lead card (desktop LeadDetail and
 * MobileLeadDetail). Shows the room / bed / expected date, "overdue" when the
 * date has passed and the lead is still open, a warning when another open lead
 * holds the same bed (or room), and a Set / Change link.
 */
export default function TentativeHoldSummary({ lead, rooms, beds, onEdit, compact = false }) {
  const { data: holdLeads = [] } = useQuery({ queryKey: HOLD_LEADS_QUERY_KEY, queryFn: fetchHoldLeads });
  const text = holdSummary(lead, rooms, beds);
  const overdue = isHoldOverdue(lead, todayLA());
  const others = isHoldShown(lead) ? otherHolders(holdLeads, lead) : [];
  const hidden = !!text && !isHoldShown(lead); // placed / closed_lost

  return (
    <div className={compact ? "py-1.5" : ""}>
      <div className="flex items-start justify-between gap-3">
        <span className={compact ? "w-24 shrink-0 text-[11px] uppercase tracking-wider text-muted-foreground" : "text-sm text-muted-foreground"}>
          Tentative hold
        </span>
        <div className="flex-1 text-right">
          {text ? (
            <span
              className="inline-block text-xs font-semibold px-2 py-0.5 rounded-md border border-dashed"
              style={{ background: TENTATIVE_STYLE.background, borderColor: TENTATIVE_STYLE.border, color: TENTATIVE_STYLE.text }}
            >
              Tentative · {text}{overdue ? " · overdue" : ""}
            </span>
          ) : (
            <span className="text-sm text-muted-foreground">None</span>
          )}
          {onEdit && (
            <button type="button" onClick={onEdit} className="ml-2 text-xs font-medium text-primary hover:underline">
              {text ? "Change" : "Set"}
            </button>
          )}
        </div>
      </div>
      {hidden && (
        <p className="text-xs text-muted-foreground mt-1">Not shown on the Vacancy Tracker (lead is {lead.status === "placed" ? "placed" : "closed"}).</p>
      )}
      {others.length > 0 && (
        <p className="text-xs text-amber-700 mt-1">
          {others.length + 1} leads holding this {lead.target_bed_id ? "bed" : "room"}: also {others.map(leadName).join(", ")}.
        </p>
      )}
    </div>
  );
}
