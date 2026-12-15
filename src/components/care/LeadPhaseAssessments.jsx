import React from "react";
import { Link } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { ClipboardCheck, ExternalLink } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { format } from "date-fns";
import {
  preAssessmentFlags, sourceLeadId, mergeById, fullAssessmentSummary,
} from "@/lib/leadPhaseAssessments";

const fmt = (v) => {
  try { return v ? format(new Date(String(v).length === 10 ? `${v}T12:00:00` : v), "MMM d, yyyy") : "—"; }
  catch { return "—"; }
};

/**
 * "From the lead": the Pre-Assessment and Full Assessment done before this
 * person became a resident. Read-only; the full forms stay on the lead page.
 * Renders nothing when there is no lead or nothing was assessed.
 */
export default function LeadPhaseAssessments({ residentId }) {
  const residentQ = useQuery({
    queryKey: ["resident-source-lead", residentId],
    queryFn: async () => (await base44.entities.Resident.filter({ id: residentId }))[0] || null,
    enabled: !!residentId,
  });
  const leadsQ = useQuery({
    queryKey: ["leads-converted-to", residentId],
    queryFn: () => base44.entities.Lead.filter({ converted_resident_id: residentId }).catch(() => []),
    enabled: !!residentId,
  });
  const leadId = sourceLeadId(residentQ.data, leadsQ.data);

  const preQ = useQuery({
    queryKey: ["lead-phase-pre", leadId],
    queryFn: () => base44.entities.PreAssessment.filter({ resident_id: leadId }).catch(() => []),
    enabled: !!leadId,
  });
  const fullQ = useQuery({
    queryKey: ["lead-phase-full", residentId, leadId],
    queryFn: async () => {
      const [onResident, onLead] = await Promise.all([
        base44.entities.InPersonAssessment.filter({ resident_id: residentId }).catch(() => []),
        leadId ? base44.entities.InPersonAssessment.filter({ resident_id: leadId }).catch(() => []) : [],
      ]);
      return mergeById(onResident, onLead);
    },
    enabled: !!residentId && (leadsQ.isFetched || !!residentQ.data),
  });

  const pres = mergeById(preQ.data);
  const fulls = fullQ.data || [];
  if (pres.length === 0 && fulls.length === 0) return null;

  return (
    <div className="space-y-2" data-testid="lead-phase-assessments">
      <div className="flex items-center gap-2">
        <h4 className="text-sm font-semibold">From the lead</h4>
        {leadId && (
          <Link to={`/leads/${leadId}`} className="ml-auto text-xs text-primary inline-flex items-center gap-1 hover:underline">
            Open the lead <ExternalLink className="w-3 h-3" />
          </Link>
        )}
      </div>

      {pres.map((pa) => {
        const flags = preAssessmentFlags(pa);
        return (
          <div key={pa.id} className="border border-border rounded-lg p-4 bg-card flex items-start gap-3">
            <div className="p-2 rounded-md bg-blue-50 text-blue-700"><ClipboardCheck className="w-4 h-4" /></div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap mb-0.5">
                <Badge variant="outline" className="text-xs bg-blue-50 text-blue-700">Pre-Assessment</Badge>
                <span className="text-xs text-muted-foreground">{fmt(pa.completed_at || pa.created_at)}</span>
                {pa.primary_diagnosis && <span className="text-xs text-muted-foreground">· {pa.primary_diagnosis}</span>}
              </div>
              {flags.length > 0 && (
                <div className="flex flex-wrap gap-1 mt-1">
                  {flags.map((f) => <Badge key={f} variant="secondary" className="text-[11px]">{f}</Badge>)}
                </div>
              )}
              {pa.summary_notes && <p className="text-sm text-muted-foreground mt-1 line-clamp-3">{pa.summary_notes}</p>}
            </div>
          </div>
        );
      })}

      {fulls.map((a) => {
        const s = fullAssessmentSummary(a);
        return (
          <div key={a.id} className="border border-border rounded-lg p-4 bg-card flex items-start gap-3">
            <div className="p-2 rounded-md bg-indigo-50 text-indigo-700"><ClipboardCheck className="w-4 h-4" /></div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap mb-0.5">
                <Badge variant="outline" className="text-xs bg-indigo-50 text-indigo-700">Full Assessment</Badge>
                <span className="text-xs text-muted-foreground">{fmt(s.date)}</span>
                {s.assessor && <span className="text-xs text-muted-foreground">· {s.assessor}</span>}
                {s.recommendation && <Badge variant="secondary" className="text-[11px]">Recommended: {s.recommendation}</Badge>}
              </div>
              {s.conditions && <p className="text-sm mt-1">Conditions: {s.conditions}</p>}
              {s.notRecommendedReason && <p className="text-sm mt-1">Why not: {s.notRecommendedReason}</p>}
              {s.diagnoses && <p className="text-xs text-muted-foreground mt-1">Diagnoses: {s.diagnoses}</p>}
              {s.notes && <p className="text-sm text-muted-foreground mt-1 line-clamp-3">{s.notes}</p>}
            </div>
          </div>
        );
      })}
    </div>
  );
}
