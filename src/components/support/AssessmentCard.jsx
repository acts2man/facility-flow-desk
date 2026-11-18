// The AI Developer's assessment of a ticket: what the reporter is trying to achieve, what kind of request it is, and what
// would have to be true for it to be fixed. This is the engineering evidence for the ticket; the earlier AI triage above it is
// labelled as history (src/lib/aiDeveloperAssessment.js explains why).
import React from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Brain, ShieldAlert, HelpCircle } from "lucide-react";
import { ASSESSMENT_CLASSIFICATIONS, classificationLabel, recommendationLabel, assessmentNextStep, assessmentSections } from "@/lib/aiDeveloperAssessment";

export default function AssessmentCard({ assessment }) {
  if (!assessment?.classification) return null;
  const style = ASSESSMENT_CLASSIFICATIONS[assessment.classification];
  const next = assessmentNextStep(assessment);
  const sections = assessmentSections(assessment);
  return (
    <Card className="mb-4 border-indigo-300 bg-white">
      <CardContent className="py-4 space-y-3">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="flex items-center gap-2 text-sm font-semibold text-indigo-900"><Brain className="w-4 h-4 text-indigo-600" />AI Developer assessment</span>
            <Badge variant="outline" className={`text-xs ${style?.cls ?? "bg-slate-100 text-slate-800 border-slate-300"}`}>{classificationLabel(assessment.classification)}</Badge>
            <Badge variant="outline" className="text-xs bg-white text-indigo-900 border-indigo-200">{recommendationLabel(assessment.recommendation)}</Badge>
            {assessment.protected_area && (
              <Badge variant="outline" className="text-xs bg-rose-100 text-rose-900 border-rose-300"><ShieldAlert className="w-3 h-3 mr-1" />Protected area</Badge>
            )}
            <Badge variant="outline" className="text-xs bg-slate-50 text-slate-700 border-slate-200">Confidence: {assessment.confidence || "low"}</Badge>
            {assessment.revision > 1 && <Badge variant="outline" className="text-xs bg-slate-50 text-slate-600 border-slate-200">Revision {assessment.revision}</Badge>}
          </div>
        </div>

        <div>
          <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">What the reporter is trying to do</p>
          <p className="text-sm text-slate-900 whitespace-pre-wrap">{assessment.intent}</p>
        </div>
        {style?.hint && <p className="text-xs text-slate-600">{style.hint}</p>}
        {assessment.summary && <p className="text-sm text-slate-800 whitespace-pre-wrap">{assessment.summary}</p>}

        {next && (
          <div className={`rounded-md border p-2 text-xs ${next.needsOwner ? "border-amber-300 bg-amber-50 text-amber-900" : "border-emerald-200 bg-emerald-50 text-emerald-900"}`}>
            <span className="font-semibold">Next: </span>{next.text}
          </div>
        )}

        {sections.map(([label, items]) => (
          <div key={label}>
            <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide flex items-center gap-1">
              {label === "Questions for the reporter" && <HelpCircle className="w-3 h-3" />}{label}
            </p>
            <ul className="text-sm text-slate-800 list-disc pl-5 space-y-0.5">
              {items.map((x, i) => <li key={i} className="whitespace-pre-wrap break-words">{x}</li>)}
            </ul>
          </div>
        ))}

        {(assessment.modules?.length > 0 || assessment.tables?.length > 0) && (
          <p className="text-xs text-slate-600">
            {assessment.modules?.length > 0 && <>Modules: {assessment.modules.join(", ")}. </>}
            {assessment.tables?.length > 0 && <>Tables: {assessment.tables.join(", ")}.</>}
          </p>
        )}
        <p className="text-[11px] text-slate-500">
          Produced by a Claude Code run that read the code and the schema. It changed no file: an assessment is a read, and a person decides what is built.
        </p>
      </CardContent>
    </Card>
  );
}
