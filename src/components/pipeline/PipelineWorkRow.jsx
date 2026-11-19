import React from "react";
import { useNavigate } from "react-router-dom";
import { useReturnTo } from "@/hooks/useReturnTo";
import { ChevronRight, ChevronDown } from "lucide-react";
import { Card } from "@/components/ui/card";
import SlaChip from "@/components/pipeline/SlaChip";
import MoveToMenu from "@/components/pipeline/MoveToMenu";
import McLtStageChip from "@/components/pipeline/McLtStageChip";
import {
  STAGE_MAP, normalizeStatus, timeInStage, SIDE_LANE_KEYS,
} from "@/lib/assessmentPipeline";
import { nextBestAction } from "@/lib/nextBestAction";

// Clickable stage pill — styled like the Board column header pill, with a
// chevron to signal it opens a menu. Used as the MoveToMenu trigger via Radix
// `asChild`, so it must forwardRef and spread the injected props (onClick,
// aria-*) onto the real <button>, otherwise the menu never opens. Click
// propagation to the row is stopped by the wrapping div in the row body.
const StagePill = React.forwardRef(function StagePill({ stage, ...props }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      title="Change stage"
      className={`inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-full transition-opacity hover:opacity-80 ${stage?.color || "bg-slate-100 text-slate-700"}`}
      {...props}
    >
      {stage?.label || "—"}
      <ChevronDown className="w-3 h-3 opacity-70" />
    </button>
  );
});

// One lead as a compact, full-width row. Shared by the Work list and Focus
// views. Reuses PipelineCard's data derivations (timeInStage), the SlaChip, and
// the exact MoveToMenu wiring (onMoveStage / onMoveLane) so advancing a stage —
// including the side-lane reason flow — behaves identically to the Board.
//   - Clicking the row (anywhere but the stage pill) opens the lead detail.
//   - Clicking the stage pill opens the Move menu.
//   - On a MasterCare Long-Term lead ONLY, the track stage chip (PR 3). Note it
//     sits NEXT TO the pipeline stage pill and never replaces it: the track is
//     parallel to lead.status, which this row still reads and moves exactly as
//     before. `isMcLt` / `mcLtEntry` default to off, so any other caller is
//     unchanged.
export default function PipelineWorkRow({
  lead, laneReason, onMoveStage, onMoveLane, rank, isMcLt = false, mcLtEntry = null,
}) {
  const navigate = useNavigate();
  const { buildReturnTo } = useReturnTo();

  const stageKey = normalizeStatus(lead.status);
  const stage = STAGE_MAP[stageKey];
  const isSideLane = SIDE_LANE_KEYS.has(stageKey);
  const nba = nextBestAction(lead);

  const initials =
    `${(lead.first_name || "").charAt(0)}${(lead.last_name || "").charAt(0)}`.toUpperCase() || "?";
  // Lead has no dedicated payer column today; read it defensively so the subline
  // enriches automatically if the record carries one.
  const payer = lead.payer_type || lead.payer || null;
  const subParts = [lead.care_level, payer].filter(Boolean);

  return (
    <Card
      className="border-border hover:shadow-sm transition-shadow cursor-pointer"
      onClick={() => navigate(buildReturnTo(`/leads/${lead.id}`))}
    >
      <div className="p-3 flex items-center gap-3 flex-wrap sm:flex-nowrap">
        {typeof rank === "number" && (
          <span className="shrink-0 w-6 text-center text-sm font-semibold text-muted-foreground">
            {rank}
          </span>
        )}

        <div className="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center shrink-0 text-xs font-semibold text-primary">
          {initials}
        </div>

        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-foreground truncate">
            {lead.first_name} {lead.last_name}
          </p>
          {subParts.length > 0 && (
            <p className="text-xs text-muted-foreground truncate capitalize">{subParts.join(" · ")}</p>
          )}
          {/* No wrapper: McLtStageChip returns null when there is nothing to
              say (another payer, or a finished lead with no track), so a
              suppressed chip leaves no empty element behind. */}
          <McLtStageChip
            isMcLt={isMcLt}
            entry={mcLtEntry}
            leadStatus={lead.status}
            className="mt-1"
          />
        </div>

        {/* Clickable stage pill = click-to-advance (same handlers as the Board) */}
        <div className="shrink-0" onClick={(e) => e.stopPropagation()}>
          <MoveToMenu
            lead={lead}
            onMoveStage={onMoveStage}
            onMoveLane={onMoveLane}
            trigger={<StagePill stage={stage} />}
          />
        </div>

        <div className="shrink-0">
          <SlaChip lead={lead} />
        </div>

        <span className="shrink-0 text-xs text-muted-foreground hidden md:inline">
          {isSideLane ? (laneReason || "") : timeInStage(lead)}
        </span>

        {nba && (
          <span
            className="shrink-0 text-xs text-foreground/70 hidden lg:inline max-w-[220px] truncate"
            title={nba}
          >
            {nba}
          </span>
        )}

        <span className="shrink-0 inline-flex items-center gap-0.5 text-xs text-primary font-medium">
          Open <ChevronRight className="w-3.5 h-3.5" />
        </span>
      </div>
    </Card>
  );
}
