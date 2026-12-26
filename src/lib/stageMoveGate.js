import { base44 } from "@/api/base44Client";
import { stageMoveBlock, isDone, isPreAssessmentDone } from "@/lib/stageMoveRules";

/** Reads the lead's assessments and approval, then applies the rule. Resolves to a message or null. */
export async function checkStageMove(lead, toStage) {
  const [pre, full, fresh] = await Promise.all([
    base44.entities.PreAssessment.filter({ resident_id: lead.id }),
    base44.entities.InPersonAssessment.filter({ resident_id: lead.id }),
    base44.entities.Lead.filter({ id: lead.id }),
  ]);
  const current = (fresh && fresh[0]) || lead;
  return stageMoveBlock({
    fromStage: current.status,
    toStage,
    preDone: isPreAssessmentDone(current, pre),
    fullDone: isDone(full),
    approved: current.approval_status === "approved",
  });
}
