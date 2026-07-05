import React, { useMemo } from "react";
import { Zap } from "lucide-react";
import { compareUrgency, isFocusable } from "@/lib/nextBestAction";
import PipelineWorkRow from "./PipelineWorkRow";

// "Focus" — a single ranked "what to do now" queue. Non-terminal, non-snoozed
// leads sorted by SLA urgency (breached first, then imminent). Reuses the Work
// list row internals, adding a rank number and the same click-to-advance pill.
export default function PipelineFocus({
  leads,
  laneReasonByLead,
  onMoveStage,
  onMoveLane,
}) {
  const ranked = useMemo(
    () => leads.filter(isFocusable).sort(compareUrgency),
    [leads],
  );

  if (ranked.length === 0) {
    return (
      <div className="rounded-lg border-2 border-dashed border-border py-16 text-center">
        <Zap className="w-6 h-6 mx-auto text-muted-foreground mb-2" />
        <p className="text-sm text-muted-foreground">Nothing needs attention right now.</p>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground px-1">
        {ranked.length} lead{ranked.length === 1 ? "" : "s"} to work, most urgent first.
      </p>
      {ranked.map((lead, i) => (
        <PipelineWorkRow
          key={lead.id}
          rank={i + 1}
          lead={lead}
          laneReason={laneReasonByLead[lead.id]}
          onMoveStage={onMoveStage}
          onMoveLane={onMoveLane}
        />
      ))}
    </div>
  );
}
