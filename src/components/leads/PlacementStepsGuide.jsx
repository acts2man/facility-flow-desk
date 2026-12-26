import React from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Check, Circle, ArrowRight } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { isDone, isPreAssessmentDone } from "@/lib/stageMoveRules";
import { placementSteps } from "@/lib/placementSteps";

// Shows the steps from assessment to Placed, which one is next, and who approves.
export default function PlacementStepsGuide({ lead }) {
  const { data: pre = [] } = useQuery({ queryKey: ["lead-pre-assessments", lead.id], queryFn: () => base44.entities.PreAssessment.filter({ resident_id: lead.id }) });
  const { data: full = [] } = useQuery({ queryKey: ["lead-full-assessments", lead.id], queryFn: () => base44.entities.InPersonAssessment.filter({ resident_id: lead.id }) });
  const { steps, next } = placementSteps({
    preDone: isPreAssessmentDone(lead, pre), fullDone: isDone(full), approvalStatus: lead.approval_status, status: lead.status,
  });
  return (
    <Card className="mb-4">
      <CardHeader className="pb-2"><CardTitle className="text-sm font-medium text-muted-foreground">Steps to Placed</CardTitle></CardHeader>
      <CardContent>
        <ol className="flex flex-wrap gap-x-4 gap-y-2 mb-3">
          {steps.map((s) => (
            <li key={s.key} className={`flex items-center gap-1.5 text-sm ${s.state === "current" ? "font-semibold text-foreground" : s.state === "done" ? "text-emerald-700" : "text-muted-foreground"}`}>
              {s.state === "done" ? <Check className="w-4 h-4" /> : s.state === "current" ? <ArrowRight className="w-4 h-4 text-primary" /> : <Circle className="w-3.5 h-3.5" />}
              {s.label}
            </li>
          ))}
        </ol>
        <p className="text-sm"><span className="font-medium">Next: </span>{next}</p>
      </CardContent>
    </Card>
  );
}
