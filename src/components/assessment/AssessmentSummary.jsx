import React from "react";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Flag } from "lucide-react";

const SCREENING_BADGE = {
  pass: "bg-emerald-100 text-emerald-700",
  restricted_flagged: "bg-amber-100 text-amber-800",
  prohibited_hold: "bg-red-100 text-red-700",
};
import { RESTRICTED_LABEL, RESTRICTED_EXPLANATION, PROHIBITED_LABEL, PROHIBITED_EXPLANATION } from "@/lib/restrictedPlacement";
const SCREENING_LABEL = {
  pass: "Pass",
  restricted_flagged: RESTRICTED_LABEL,
  prohibited_hold: PROHIBITED_LABEL,
};

// Read-only placement-review summary for a lead. Single source of truth for both
// the Placement Decision dialog and the Lead detail "Placement review" card.
// Pass `lead` (for screening_result) and/or `leadId`. `bare` drops the outer
// muted box + heading for use inside an already-titled card.
export default function AssessmentSummary({ lead, leadId, bare = false }) {
  const id = leadId || lead?.id;

  const { data: leadConditions = [] } = useQuery({
    queryKey: ["lead-conditions", id],
    queryFn: () => base44.entities.LeadCondition.filter({ lead_id: id }),
    enabled: !!id,
  });
  const { data: title22 = [] } = useQuery({
    queryKey: ["title22-conditions"],
    queryFn: () => base44.entities.Title22Condition.list(),
  });
  const { data: leadEvents = [] } = useQuery({
    queryKey: ["lead-events", id],
    queryFn: () => base44.entities.LeadEvent.filter({ lead_id: id }, "-occurred_at"),
    enabled: !!id,
  });
  const { data: inPersonAssessments = [] } = useQuery({
    queryKey: ["inperson-assessment", id],
    queryFn: () => base44.entities.InPersonAssessment.filter({ resident_id: id }),
    enabled: !!id,
  });
  const inPerson = inPersonAssessments[0];

  const t22ByCode = Object.fromEntries(title22.map((c) => [c.code, c]));
  const flaggedConditions = leadConditions
    .filter((lc) => lc.present !== false)
    .map((lc) => {
      const c = t22ByCode[lc.condition_code] || {};
      return {
        code: lc.condition_code,
        label: c.label || lc.condition_code,
        classification: String(c.classification || "").toLowerCase(),
        detail: lc.detail || "",
      };
    });
  const flagEvents = leadEvents.filter((e) => e.event_type === "flag").slice(0, 6);
  const screening = lead?.screening_result;

  // Approval line (Pending / Approved by … / Denied by … — note).
  const approval = lead?.approval_status;
  const fmtDate = (v) => { try { return v ? new Date(v).toLocaleDateString() : ""; } catch { return ""; } };
  let approvalText = null;
  let approvalClass = "bg-slate-100 text-slate-700";
  if (approval === "pending") {
    approvalText = `Pending${lead?.approval_requested_by ? ` — requested by ${lead.approval_requested_by}` : ""}`;
    approvalClass = "bg-amber-100 text-amber-800";
  } else if (approval === "approved") {
    approvalText = `Approved${lead?.approval_decided_by ? ` by ${lead.approval_decided_by}` : ""}${lead?.approval_decided_at ? ` on ${fmtDate(lead.approval_decided_at)}` : ""}`;
    approvalClass = "bg-emerald-100 text-emerald-700";
  } else if (approval === "denied") {
    approvalText = `Denied${lead?.approval_decided_by ? ` by ${lead.approval_decided_by}` : ""}${lead?.approval_note ? ` — ${lead.approval_note}` : ""}`;
    approvalClass = "bg-red-100 text-red-700";
  }

  const body = (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <span className="text-sm text-muted-foreground">Screening:</span>
        {screening ? (
          <Badge className={`${SCREENING_BADGE[screening] || "bg-slate-100 text-slate-700"} border-0`}>
            {SCREENING_LABEL[screening] || screening}
          </Badge>
        ) : (
          <span className="text-sm text-muted-foreground">—</span>
        )}
      </div>

      {screening === "restricted_flagged" && approval !== "approved" && (
        <p className="text-xs text-amber-800 bg-amber-50 rounded px-2 py-1">{RESTRICTED_EXPLANATION}</p>
      )}

      {screening === "prohibited_hold" && approval !== "approved" && (
        <p className="text-xs text-red-800 bg-red-50 rounded px-2 py-1">{PROHIBITED_EXPLANATION}</p>
      )}

      {approvalText && (
        <div className="flex items-start gap-2">
          <span className="text-sm text-muted-foreground shrink-0">Approval:</span>
          <Badge className={`${approvalClass} border-0`}>{approvalText}</Badge>
        </div>
      )}

      <div className="space-y-1">
        <p className="text-sm text-muted-foreground">Flagged conditions</p>
        {flaggedConditions.length === 0 ? (
          <p className="text-xs text-muted-foreground italic">None recorded</p>
        ) : (
          flaggedConditions.map((c) => (
            <div key={c.code} className={`rounded-md px-2 py-1 text-xs ${c.classification === "prohibited" ? "bg-red-50 text-red-700" : c.classification === "restricted" ? "bg-amber-50 text-amber-800" : "bg-slate-50 text-slate-700"}`}>
              <span className="font-medium">{c.label}</span>
              {c.classification && <span className="opacity-70"> · {c.classification}</span>}
              {c.detail && <span className="block opacity-80">{c.detail}</span>}
            </div>
          ))
        )}
      </div>

      <div className="space-y-1">
        <p className="text-sm text-muted-foreground">Raised flags</p>
        {flagEvents.length === 0 ? (
          <p className="text-xs text-muted-foreground italic">None</p>
        ) : (
          flagEvents.map((e, i) => (
            <div key={e.id || i} className={`flex items-start gap-1.5 text-xs ${e.severity === "high" ? "text-red-700" : "text-amber-800"}`}>
              <Flag className="w-3 h-3 mt-0.5 shrink-0" />
              <span>{e.detail || "Flag"}{e.severity ? ` (${e.severity})` : ""}</span>
            </div>
          ))
        )}
      </div>

      <div className="space-y-0.5">
        <p className="text-sm text-muted-foreground">Assessor recommendation</p>
        {inPerson ? (
          <>
            <p className="text-sm font-medium text-foreground">{inPerson.recommendation || "—"}</p>
            {inPerson.conditions_required && <p className="text-xs text-muted-foreground">Conditions: {inPerson.conditions_required}</p>}
            {inPerson.not_recommended_reason && <p className="text-xs text-muted-foreground">Reason: {inPerson.not_recommended_reason}</p>}
          </>
        ) : (
          <p className="text-xs text-muted-foreground italic">No in-person assessment on file</p>
        )}
      </div>
    </div>
  );

  if (bare) return body;
  return (
    <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-3">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Assessment summary</p>
      {body}
    </div>
  );
}
