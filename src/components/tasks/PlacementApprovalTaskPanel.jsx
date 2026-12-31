import React, { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ClipboardCheck, ExternalLink, HelpCircle, Send } from "lucide-react";
import PreScreen from "@/components/assessment/PreScreen";
import InPersonAssessmentForm from "@/components/assessment/InPersonAssessmentForm";
import AssessmentSummary from "@/components/assessment/AssessmentSummary";
import PlacementApprovalControls from "@/components/assessment/PlacementApprovalControls";
import { prohibitedRateWarning } from "@/lib/restrictedPlacement";
import { isPlacementApprovalTask, placementQuestionBody } from "@/lib/placementApprovalTask";

/**
 * Everything the approver needs, inside the "Approve placement" task:
 * the screening summary, the Pre-Assessment and Full Assessment (opened read-only),
 * Approve / Deny (the same controls as the lead card), and Ask a question, which
 * posts on this task so the agent who asked for approval (the task's creator) is told.
 */
export default function PlacementApprovalTaskPanel({ task, onPostUpdate, busy }) {
  const qc = useQueryClient();
  const leadId = isPlacementApprovalTask(task) ? task.source_entity_id : null;
  const [preOpen, setPreOpen] = useState(false);
  const [fullOpen, setFullOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [question, setQuestion] = useState("");

  const leadQ = useQuery({
    queryKey: ["lead", leadId],
    queryFn: async () => (await base44.entities.Lead.filter({ id: leadId }))[0] || null,
    enabled: !!leadId,
  });
  const fullQ = useQuery({
    queryKey: ["inperson-assessment", leadId],
    queryFn: () => base44.entities.InPersonAssessment.filter({ resident_id: leadId }),
    enabled: !!leadId,
  });

  if (!leadId) return null;
  const lead = leadQ.data;
  const full = (fullQ.data || [])[0] || null;
  const open = ["pending", "rework", "submitted"].includes(task.status);

  const sendQuestion = async () => {
    const body = placementQuestionBody(question);
    if (!body) return;
    await onPostUpdate(body, []);
    setQuestion("");
    setAsking(false);
  };

  return (
    <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-3" data-testid="placement-approval-panel">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" className="gap-1.5" disabled={!lead} onClick={() => setPreOpen(true)}>
          <ClipboardCheck className="w-4 h-4" /> View Pre-Assessment
        </Button>
        <Button size="sm" variant="outline" className="gap-1.5" disabled={!full} onClick={() => setFullOpen(true)}
          title={full ? undefined : "No Full Assessment saved yet"}>
          <ClipboardCheck className="w-4 h-4" /> View Full Assessment
        </Button>
        <Link to={`/leads/${leadId}`} className="ml-auto text-sm text-primary inline-flex items-center gap-1 hover:underline">
          Open the lead card <ExternalLink className="w-3.5 h-3.5" />
        </Link>
      </div>

      {lead && <AssessmentSummary lead={lead} bare />}

      {lead?.screening_result === "prohibited_hold" && (
        <div className="rounded-md border border-border bg-background px-3 py-2 text-sm space-y-1" data-testid="placement-proposed-rate">
          <div>
            <span className="text-muted-foreground">Proposed monthly rate: </span>
            <span className="font-medium">{Number(full?.placement_rate_agreed) > 0 ? `$${Number(full.placement_rate_agreed).toLocaleString("en-US")}` : "not entered yet"}</span>
          </div>
          {prohibitedRateWarning(lead, full?.placement_rate_agreed) && (
            <div className="rounded bg-amber-50 text-amber-800 px-2 py-1 text-xs" data-testid="placement-low-rate-warning">
              {prohibitedRateWarning(lead, full?.placement_rate_agreed)}
            </div>
          )}
        </div>
      )}

      {lead && open && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <PlacementApprovalControls
              lead={lead}
              onDone={() => {
                qc.invalidateQueries({ queryKey: ["tasks"] });
                qc.invalidateQueries({ queryKey: ["lead", leadId] });
              }}
            />
            <Button size="sm" variant={asking ? "secondary" : "outline"} className="gap-1.5" disabled={busy}
              onClick={() => { setAsking((v) => !v); setQuestion(""); }}>
              <HelpCircle className="w-4 h-4" /> Ask a question
            </Button>
          </div>
          {asking && (
            <div className="space-y-1.5">
              <Textarea
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="What do you want to ask the agent? They are notified, and the request stays open."
                rows={3}
                className="text-sm"
                autoFocus
              />
              <div className="flex justify-end">
                <Button size="sm" disabled={busy || !question.trim()} onClick={sendQuestion} className="gap-1.5">
                  <Send className="w-4 h-4" /> Send question
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {lead && <PreScreen open={preOpen} onOpenChange={setPreOpen} lead={lead} viewOnly />}
      {full && (
        <InPersonAssessmentForm open={fullOpen} onOpenChange={setFullOpen} leadId={leadId} lead={lead} existing={full} viewOnly />
      )}
    </div>
  );
}
