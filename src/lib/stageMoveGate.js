import { base44 } from "@/api/base44Client";
import { stageMoveBlock, isDone, isPreAssessmentDone } from "@/lib/stageMoveRules";
import { isMCLongTermLead } from "@/lib/mcLongTermTrack";
import { mcLtTrackList } from "@/lib/mcLongTermTrackApi";
import { APPROVED_SBA_DOC_TYPE, wrapDocsOfType } from "@/lib/leadWrapPacket";

/** MasterCare Long-Term facts for the Placed gate, or null when the lead is on another payer. */
async function mcLtPlacedFacts(lead) {
  const aliases = await base44.entities.PayerAlias.list().catch(() => []);
  if (!isMCLongTermLead(lead, aliases)) return null;
  const [rows, docs] = await Promise.all([
    mcLtTrackList([lead.id]).catch(() => []),
    base44.entities.LeadDocument.filter({ lead_id: lead.id, document_type: APPROVED_SBA_DOC_TYPE }).catch(() => []),
  ]);
  const track = (rows || []).find((r) => r.lead_id === lead.id) || null;
  return { wrapApproved: !!track?.wrap_approved_at, sbaUploaded: wrapDocsOfType(docs, APPROVED_SBA_DOC_TYPE).length > 0 };
}

/** Reads the lead's assessments and approval, then applies the rule. Resolves to a message or null. */
export async function checkStageMove(lead, toStage) {
  const [pre, full, fresh] = await Promise.all([
    base44.entities.PreAssessment.filter({ resident_id: lead.id }),
    base44.entities.InPersonAssessment.filter({ resident_id: lead.id }),
    base44.entities.Lead.filter({ id: lead.id }),
  ]);
  const current = (fresh && fresh[0]) || lead;
  const mcLt = toStage === "placed" ? await mcLtPlacedFacts(current) : null;
  return stageMoveBlock({
    fromStage: current.status,
    toStage,
    preDone: isPreAssessmentDone(current, pre),
    fullDone: isDone(full),
    approved: current.approval_status === "approved",
    mcLt,
  });
}
