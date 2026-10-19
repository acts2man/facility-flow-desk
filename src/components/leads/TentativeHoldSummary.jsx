import React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/use-toast";
import { todayLA } from "@/lib/dateLA";
import { facilityLabel } from "@/lib/leadCardFields";
import {
  holdPlaceText, holdDateText, tentativeStatusLabel, isHoldOverdue, isHoldShown, otherHolders, leadName, TENTATIVE_STYLE,
} from "@/lib/tentativeHold";
import { fetchHoldLeads, clearTentativeHold, HOLD_LEADS_QUERY_KEY } from "@/lib/tentativeHoldData";

/**
 * "Hold a room for this lead" box on the lead page (desktop LeadDetail and
 * MobileLeadDetail). Unset: explanation + a full-size "Set tentative hold"
 * button. Set: "Tentative: <home> · Rm X · Bed Y", the status label, the date
 * (or "date not set"), "overdue" when past and still open, a same-bed warning,
 * and Change / Clear. With no status yet, a "Set status" button opens the same
 * Change dialog (onEdit). Clear writes only the lead's hold columns (Lead.update).
 */
export default function TentativeHoldSummary({ lead, facilities, rooms, beds, onEdit }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: holdLeads = [] } = useQuery({ queryKey: HOLD_LEADS_QUERY_KEY, queryFn: fetchHoldLeads });

  const clear = useMutation({
    mutationFn: () => clearTentativeHold(lead),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["lead", lead.id] });
      qc.invalidateQueries({ queryKey: ["leads"] });
      toast({ title: "Tentative hold cleared" });
    },
    onError: (err) => toast({ title: "Couldn't clear the hold", description: err?.message || String(err), variant: "destructive" }),
  });

  const place = holdPlaceText(lead, { facilities, rooms, beds, facilityLabelFn: facilityLabel });
  const status = tentativeStatusLabel(lead);
  const overdue = isHoldOverdue(lead, todayLA());
  const others = isHoldShown(lead) ? otherHolders(holdLeads, lead) : [];
  const hidden = !!place && !isHoldShown(lead); // placed / closed_lost

  return (
    <div className="rounded-lg border-2 border-dashed p-3 space-y-2" style={{ borderColor: TENTATIVE_STYLE.border, background: TENTATIVE_STYLE.background }}>
      <div>
        <p className="text-sm font-semibold" style={{ color: TENTATIVE_STYLE.text }}>Hold a room for this lead</p>
        <p className="text-xs text-muted-foreground">Shows on the Vacancy Tracker as a Tentative card. It does not reserve the bed.</p>
      </div>
      {place ? (
        <>
          <p className="text-sm font-semibold" style={{ color: TENTATIVE_STYLE.text }}>{place}</p>
          {status ? (
            <p className="text-sm text-foreground">Status: {status}</p>
          ) : (
            // No status yet: make it hard to miss. Opens the same Change dialog
            // (onEdit); there is no separate save path.
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm text-foreground">Status: not set</p>
              <Button size="sm" variant="secondary" onClick={onEdit}>Set status</Button>
            </div>
          )}
          <p className={`text-sm ${overdue ? "font-semibold text-amber-700" : "text-foreground"}`}>
            Move-in: {holdDateText(lead)}{overdue ? " · overdue" : ""}
          </p>
          {hidden && (
            <p className="text-xs text-muted-foreground">Not shown on the Vacancy Tracker (lead is {lead.status === "placed" ? "placed" : "closed"}).</p>
          )}
          {others.length > 0 && (
            <p className="text-xs text-amber-700">
              {others.length + 1} leads holding this {lead.target_bed_id ? "bed" : "room"}: also {others.map(leadName).join(", ")}.
            </p>
          )}
          <div className="flex flex-wrap gap-2 pt-1">
            <Button size="sm" onClick={onEdit}>Change</Button>
            <Button size="sm" variant="outline" onClick={() => clear.mutate()} disabled={clear.isPending}>
              {clear.isPending ? "Clearing..." : "Clear"}
            </Button>
          </div>
        </>
      ) : (
        <Button className="w-full" onClick={onEdit}>Set tentative hold</Button>
      )}
    </div>
  );
}
