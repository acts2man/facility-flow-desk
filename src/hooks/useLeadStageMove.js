import { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { format, addDays } from "date-fns";
import { useActor } from "@/hooks/useActor";
import { useToast } from "@/components/ui/use-toast";
import { normalizeStatus, STAGE_MAP, SIDE_LANE_KEYS } from "@/lib/assessmentPipeline";
import { checkStageMove } from "@/lib/stageMoveGate";

// Shared hook that encapsulates advancing a lead's pipeline stage and moving a
// lead into a side lane (On Hold – Recheck / Closed – Lost). This REPLICATES the
// exact writes Pipeline.jsx performs inline (stageMoveMutation / laneMoveMutation
// + ReasonPickerSheet flow) so the lead-detail cockpit stepper can drive the same
// transitions without importing Pipeline. Kept generic and UI-agnostic — Pipeline
// can adopt this later; it is intentionally NOT wired into Pipeline now.
//
// Side-lane moves need a reason before they commit, so the caller collects it via
// ReasonPickerSheet: call `startLaneMove(lead, laneKey)` to open the sheet, wire
// the sheet's onConfirm to `confirmLaneMove`, and its close to `cancelLaneMove`.
//
// Usage:
//   const move = useLeadStageMove();
//   move.moveStage(lead, "pre_assessment");   // main-column advance
//   move.startLaneMove(lead, "closed_lost");  // opens reason sheet
//   <ReasonPickerSheet open={!!move.laneMove} laneKey={move.laneMove?.laneKey}
//     lead={move.laneMove?.lead} isPending={move.isPending}
//     onConfirm={move.confirmLaneMove} onOpenChange={(v)=>{ if(!v) move.cancelLaneMove(); }} />
export function useLeadStageMove(options = {}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { actorUserId, actorRole } = useActor();
  const [laneMove, setLaneMove] = useState(null); // { lead, laneKey } pending reason

  // Refresh both the board-level lists and the per-lead detail queries so every
  // surface that reads this lead (Pipeline board, lead detail, activity timeline)
  // reflects the move.
  const invalidate = (leadId) => {
    qc.invalidateQueries({ queryKey: ["leads"] });
    qc.invalidateQueries({ queryKey: ["lead-events"] });
    if (leadId) {
      qc.invalidateQueries({ queryKey: ["lead", leadId] });
      qc.invalidateQueries({ queryKey: ["lead-events", leadId] });
    }
    options.onMoved?.();
  };

  // Move a lead between MAIN columns: set status + reset stage/activity clocks,
  // clear any snooze, and log a stage_change event. Mirrors Pipeline's
  // stageMoveMutation exactly.
  const stageMoveMutation = useMutation({
    mutationFn: async ({ lead, toStage }) => {
      const now = new Date().toISOString();
      const fromStage = normalizeStatus(lead.status);
      await base44.entities.Lead.update(lead.id, {
        status: toStage,
        stage_entered_at: now,
        last_activity_at: now,
        snooze_until: null,
      });
      await base44.entities.LeadEvent.create({
        lead_id: lead.id,
        event_type: "stage_change",
        from_stage: fromStage,
        to_stage: toStage,
        actor_user_id: actorUserId,
        actor_role: actorRole,
        occurred_at: now,
      });
    },
    onSuccess: (_, { lead, toStage }) => {
      invalidate(lead.id);
      toast({ title: `Moved to ${STAGE_MAP[toStage]?.label || toStage}` });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  // Move a lead INTO a side lane (reason already collected). Logs a hold /
  // closed_lost event; defaults recheck_due_date to +90d for On Hold. Mirrors
  // Pipeline's laneMoveMutation exactly.
  const laneMoveMutation = useMutation({
    mutationFn: async ({ lead, laneKey, reason_code, detail }) => {
      const now = new Date().toISOString();
      const update = { status: laneKey, last_activity_at: now };
      if (laneKey === "on_hold_recheck" && !lead.recheck_due_date) {
        update.recheck_due_date = format(addDays(new Date(), 90), "yyyy-MM-dd");
      }
      await base44.entities.Lead.update(lead.id, update);
      await base44.entities.LeadEvent.create({
        lead_id: lead.id,
        event_type: laneKey === "on_hold_recheck" ? "hold" : "closed_lost",
        reason_code,
        detail: detail || null,
        actor_user_id: actorUserId,
        actor_role: actorRole,
        occurred_at: now,
      });
    },
    onSuccess: (_, { lead, laneKey }) => {
      invalidate(lead.id);
      setLaneMove(null);
      toast({ title: `Moved to ${STAGE_MAP[laneKey]?.label || laneKey}` });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  // Route a target key to the right transition: side lanes open the reason sheet,
  // everything else advances the stage directly. No-op when already there.
  const moveTo = (lead, targetKey) => {
    if (!lead || normalizeStatus(lead.status) === targetKey) return;
    if (SIDE_LANE_KEYS.has(targetKey)) startLaneMove(lead, targetKey);
    else moveStage(lead, targetKey);
  };

  const moveStage = async (lead, toStage) => {
    if (!lead || normalizeStatus(lead.status) === toStage) return;
    try {
      const block = await checkStageMove(lead, toStage);
      if (block) {
        toast({ title: "Can't move this lead yet", description: block, variant: "destructive" });
        return;
      }
    } catch (err) {
      toast({ title: "Couldn't check this move", description: err.message, variant: "destructive" });
      return;
    }
    stageMoveMutation.mutate({ lead, toStage });
  };

  const startLaneMove = (lead, laneKey) => setLaneMove({ lead, laneKey });
  const cancelLaneMove = () => setLaneMove(null);
  const confirmLaneMove = ({ reason_code, detail }) => {
    if (!laneMove) return;
    laneMoveMutation.mutate({ lead: laneMove.lead, laneKey: laneMove.laneKey, reason_code, detail });
  };

  return {
    moveTo,
    moveStage,
    startLaneMove,
    cancelLaneMove,
    confirmLaneMove,
    laneMove,
    isPending: stageMoveMutation.isPending || laneMoveMutation.isPending,
  };
}

export default useLeadStageMove;
