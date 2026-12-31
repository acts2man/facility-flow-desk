import { readyToPlace } from "@/lib/readyToPlace";
import React from "react";
import { useNavigate } from "react-router-dom";
import { useReturnTo } from "@/hooks/useReturnTo";
import { User, MessageSquarePlus, GripVertical, Trash2 } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import SlaChip from "@/components/pipeline/SlaChip";
import MoveToMenu from "@/components/pipeline/MoveToMenu";
import McLtStageChip from "@/components/pipeline/McLtStageChip";
import { timeInStage, formatRelative, SIDE_LANE_KEYS, normalizeStatus } from "@/lib/assessmentPipeline";

const CARE_COLORS = {
  low:        "bg-emerald-50 text-emerald-700",
  medium:     "bg-amber-50 text-amber-700",
  high:       "bg-orange-50 text-orange-700",
  dementia:   "bg-purple-50 text-purple-700",
  palliative: "bg-red-50 text-red-700",
};

// A single lead card on the pipeline board.
//   - name, time-in-stage, SLA/snooze chip
//   - on a MAIN column: the latest Working Update (detail + relative time)
//   - on a SIDE lane: the reason label instead
//   - Working Update control + "Move to…" menu (phone) and HTML5 drag (desktop)
//   - on a MasterCare Long-Term lead ONLY: that lead's track stage (PR 3)
//
// `isMcLt` / `mcLtEntry` default to off, so every other caller of this card —
// and every lead on any other payer — renders exactly as it did before.
export default function PipelineCard({
  lead, latestUpdate, laneReason, onWorkingUpdate, onMoveStage, onMoveLane, onDragStart, onDragEnd, canDelete, onDelete,
  isMcLt = false, mcLtEntry = null,
}) {
  const navigate = useNavigate();
  const { buildReturnTo } = useReturnTo();
  const isSideLane = SIDE_LANE_KEYS.has(normalizeStatus(lead.status));

  // One definition, rendered either bare (every non-MC-LT lead, exactly as
  // before this PR) or inside the chip wrapper. `&&` is kept rather than a
  // ternary so a missing care level renders nothing, as it always did.
  const careLevelBadge = lead.care_level && (
    <Badge variant="outline" className={`text-xs capitalize ${CARE_COLORS[lead.care_level] || ""}`}>
      {lead.care_level}
    </Badge>
  );

  const ready = readyToPlace(lead, { isMcLt, mcLtTrack: mcLtEntry });

  return (
    <Card
      draggable
      onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; onDragStart?.(lead); }}
      onDragEnd={() => onDragEnd?.()}
      className={ready
        ? "border-2 border-green-500 bg-green-50 hover:shadow-md transition-shadow cursor-pointer overflow-hidden"
        : "border-border hover:shadow-md transition-shadow cursor-pointer overflow-hidden"}
      onClick={() => navigate(buildReturnTo(`/leads/${lead.id}`))}
    >
      <CardContent className="p-3 space-y-2">
        {/* Top row: drag handle + name */}
        <div className="flex items-center gap-2">
          <GripVertical className="w-3.5 h-3.5 text-muted-foreground shrink-0 hidden sm:block" />
          <div className="w-6 h-6 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
            <User className="w-3 h-3 text-primary" />
          </div>
          <p className="text-sm font-semibold text-foreground truncate flex-1 min-w-0">
            {lead.first_name} {lead.last_name}
          </p>
          {canDelete && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onDelete?.(lead); }}
              title="Remove from pipeline"
              aria-label="Remove from pipeline"
              className="shrink-0 -mr-1 p-1 rounded text-muted-foreground/50 hover:text-destructive hover:bg-destructive/10 transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Time in stage + SLA / snooze chip */}
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs text-muted-foreground">{timeInStage(lead)}</span>
          <SlaChip lead={lead} />
        </div>

        {/* Care level, and on a MasterCare Long-Term lead the track stage beside
            it. A lead that is NOT MC-LT renders the badge exactly as it did
            before this PR — no wrapper element is introduced, so its markup is
            byte-identical (pinned by mcLtPipelineCardMarkup.test.jsx). The
            wrapper exists only to lay the chip out next to the badge. */}
        {isMcLt ? (
          <div className="flex items-center gap-1.5 flex-wrap">
            {careLevelBadge}
            <McLtStageChip isMcLt={isMcLt} entry={mcLtEntry} leadStatus={lead.status} />
          </div>
        ) : (
          careLevelBadge
        )}

        {/* Side lane: reason label. Main column: latest working update. */}
        {isSideLane ? (
          <div className="rounded-md bg-muted/60 px-2 py-1.5">
            <p className="text-xs font-medium text-foreground">
              {laneReason || "No reason recorded"}
            </p>
          </div>
        ) : (
          <div className="rounded-md bg-muted/40 px-2 py-1.5">
            {latestUpdate ? (
              <>
                <p className="text-xs text-foreground line-clamp-2">{latestUpdate.detail}</p>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  {formatRelative(latestUpdate.occurred_at)}
                </p>
              </>
            ) : (
              <p className="text-xs text-muted-foreground italic">No updates yet</p>
            )}
          </div>
        )}

        {/* Actions */}
        <div className="flex items-center gap-2 pt-2 border-t border-border" onClick={(e) => e.stopPropagation()}>
          <Button
            size="sm"
            variant="secondary"
            className="h-9 flex-1 text-xs"
            onClick={() => onWorkingUpdate(lead)}
          >
            <MessageSquarePlus className="w-3.5 h-3.5 mr-1" />Update
          </Button>
          <MoveToMenu lead={lead} onMoveStage={onMoveStage} onMoveLane={onMoveLane} />
        </div>
        {ready ? <p className="text-xs font-semibold text-green-800">Approved - ready to move to Placed</p> : null}
      </CardContent>
    </Card>
  );
}
