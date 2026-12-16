import React from "react";
import { Phone, MessageSquare, Mail, Check, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import SlaChip from "@/components/pipeline/SlaChip";
import MoveToMenu from "@/components/pipeline/MoveToMenu";
import ReasonPickerSheet from "@/components/pipeline/ReasonPickerSheet";
import { MAIN_STAGES, normalizeStatus } from "@/lib/assessmentPipeline";
import { useLeadStageMove } from "@/hooks/useLeadStageMove";
import { useMcLtTrack } from "@/hooks/useMcLtTrack";

// Cockpit header mounted at the very top of the desktop lead-detail page. It ADDS
// a compact command surface above the existing identity/section layout:
//   • a horizontal stage stepper (MAIN_STAGES) with completed/current markers;
//     tapping any stage opens the shared "Move to…" menu (reused verbatim from the
//     pipeline board) wired to useLeadStageMove — including the reason sheet for
//     the On Hold / Closed – Lost side lanes.
//   • the live SLA chip (same SlaChip the board uses).
//   • Call / Text / Email quick actions using the lead's phone (falling back to
//     the responsible party's) and email. Actions with no contact value are hidden.
//
// MasterCare Long-Term (PR 2): when `mcLtEnabled` is true — the lead's primary
// payer is MasterCare Long-Term AND the signed-in user holds one of the five
// roles, both decided by LeadDetail — a small chip shows the track's stage
// beside the SLA chip. The read shares its query key with the card below, so
// the chip costs no extra request. With `mcLtEnabled` false (every other payer,
// every other role, and the default when the prop is omitted) nothing is
// fetched and this header renders exactly as it did before.
//
// This is purely additive — the page's existing name/badge/action row and all its
// sections stay exactly as they were.
export default function CockpitHeader({ lead, rpPhone, rpEmail, mcLtEnabled = false }) {
  const move = useLeadStageMove();
  const mcLt = useMcLtTrack(lead?.id, mcLtEnabled);
  const mcLtStageLabel = (mcLtEnabled && mcLt.exists && mcLt.track?.stage_label) || null;

  const current = normalizeStatus(lead.status);
  // Index of the current stage within the main flow. -1 means the lead sits in a
  // side lane (on hold / closed) and no main stage is "current".
  const currentIndex = MAIN_STAGES.findIndex((s) => s.key === current);

  const phone = (lead.phone || rpPhone || "").trim();
  const email = (lead.email || rpEmail || "").trim();
  // tel:/sms: want the bare digits (+ leading plus); mailto: wants the address.
  const telValue = phone.replace(/[^\d+]/g, "");

  return (
    <div className="mb-5 rounded-xl border border-border bg-card p-4">
      {/* Top row: stepper + SLA chip. Phones: the stages wrap onto more
          lines (all visible, no sideways swipe) and the SLA chip goes below. */}
      <div className="flex items-start justify-between gap-3 max-md:flex-col max-md:gap-2">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 -mb-1 max-md:flex-wrap max-md:overflow-visible max-md:gap-y-2">
          {MAIN_STAGES.map((stage, i) => {
            const isCurrent = i === currentIndex;
            const isComplete = currentIndex > -1 && i < currentIndex;
            const pill = (
              <button
                type="button"
                className={`inline-flex items-center gap-1 shrink-0 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                  isCurrent
                    ? `${stage.color} ${stage.borderColor}`
                    : isComplete
                    ? "bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100"
                    : "bg-muted/40 text-muted-foreground border-border hover:bg-muted"
                }`}
              >
                {isComplete && <Check className="w-3 h-3" />}
                {stage.label}
                <ChevronDown className="w-3 h-3 opacity-60" />
              </button>
            );
            return (
              <React.Fragment key={stage.key}>
                {i > 0 && <span className="text-muted-foreground/40 shrink-0">›</span>}
                <MoveToMenu
                  lead={lead}
                  onMoveStage={move.moveStage}
                  onMoveLane={move.startLaneMove}
                  trigger={pill}
                />
              </React.Fragment>
            );
          })}
        </div>
        <div className="flex shrink-0 items-center gap-2 pt-0.5">
          {mcLtStageLabel && (
            <span className="inline-flex shrink-0 items-center rounded-full border border-teal-300 bg-teal-100 px-2.5 py-1 text-xs font-medium text-teal-800">
              MasterCare Long-Term: {mcLtStageLabel}
            </span>
          )}
          <SlaChip lead={lead} />
        </div>
      </div>

      {/* Quick actions: Call / Text / Email. Hidden when the contact is missing. */}
      {(phone || email) && (
        <div className="flex flex-wrap items-center gap-2 mt-3 pt-3 border-t border-border">
          {phone && (
            <>
              <Button asChild variant="outline" size="sm">
                <a href={`tel:${telValue}`}>
                  <Phone className="w-3.5 h-3.5 mr-1.5" />Call
                </a>
              </Button>
              <Button asChild variant="outline" size="sm">
                <a href={`sms:${telValue}`}>
                  <MessageSquare className="w-3.5 h-3.5 mr-1.5" />Text
                </a>
              </Button>
            </>
          )}
          {email && (
            <Button asChild variant="outline" size="sm">
              <a href={`mailto:${email}`}>
                <Mail className="w-3.5 h-3.5 mr-1.5" />Email
              </a>
            </Button>
          )}
        </div>
      )}

      {/* Reason picker for side-lane moves (On Hold / Closed – Lost), driven by the
          shared hook — same flow the pipeline board uses. */}
      <ReasonPickerSheet
        open={!!move.laneMove}
        onOpenChange={(v) => { if (!v) move.cancelLaneMove(); }}
        laneKey={move.laneMove?.laneKey}
        lead={move.laneMove?.lead}
        isPending={move.isPending}
        onConfirm={move.confirmLaneMove}
      />
    </div>
  );
}
