import React from "react";
import { useNavigate } from "react-router-dom";
import { useReturnTo } from "@/hooks/useReturnTo";
import { User, X, ArrowRight, ClipboardList, Calendar, SkipForward } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import SlaChip from "@/components/pipeline/SlaChip";
import { STAGE_MAP } from "@/lib/assessmentPipeline";
import { format } from "date-fns";

const CARE_COLORS = {
  low:        "bg-emerald-50 text-emerald-700",
  medium:     "bg-amber-50 text-amber-700",
  high:       "bg-orange-50 text-orange-700",
  dementia:   "bg-purple-50 text-purple-700",
  palliative: "bg-red-50 text-red-700",
};

// Stages where the button opens a form/scheduler on the lead detail page
const FORM_STAGES = {
  new:                  { icon: Calendar,      label: "Schedule Pre-Assessment" },
  pre_assess_scheduled: { icon: ClipboardList, label: "Complete Pre-Assessment" },
  pre_assess_complete:  { icon: Calendar,      label: "Schedule In-Person" },
  in_person_scheduled:  { icon: ClipboardList, label: "Complete In-Person" },
  in_person_complete:   { icon: Calendar,      label: "Schedule Facility Tour" },
  facility_tour:        { icon: ClipboardList, label: "Record Decision" },
};

export default function PipelineCard({ lead, onAdvance, onCloseLost, onSkipTour, isAdvancing }) {
  const navigate = useNavigate();
  const { buildReturnTo } = useReturnTo();
  const stage = STAGE_MAP[lead.status];
  const nextStage = stage?.nextStage ? STAGE_MAP[stage.nextStage] : null;
  const canAdvance = !!nextStage && lead.status !== "placed" && lead.status !== "closed_lost";
  const canClose = lead.status !== "placed" && lead.status !== "closed_lost";
  const formStage = FORM_STAGES[lead.status];

  return (
    <Card
      className="border-border hover:shadow-md transition-shadow cursor-pointer overflow-hidden"
      onClick={() => navigate(buildReturnTo(`/leads/${lead.id}`))}
    >
      <CardContent className="p-3 space-y-2">
        {/* SLA chip — top, full width so it doesn't fight the stage badge */}
        <SlaChip lead={lead} />

        {/* Name */}
        <div className="flex items-center gap-2">
          <div className="w-6 h-6 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
            <User className="w-3 h-3 text-primary" />
          </div>
          <p className="text-sm font-semibold text-foreground truncate">
            {lead.first_name} {lead.last_name}
          </p>
        </div>

        {/* Meta */}
        <div className="flex flex-wrap gap-1">
          {lead.care_level && (
            <Badge variant="outline" className={`text-xs capitalize ${CARE_COLORS[lead.care_level] || ""}`}>
              {lead.care_level}
            </Badge>
          )}
          {lead.date_of_birth && (
            <span className="text-xs text-muted-foreground">
              DOB {format(new Date(lead.date_of_birth + "T12:00:00"), "MM/dd/yy")}
            </span>
          )}
        </div>

        {lead.assigned_agent && (
          <p className="text-xs text-muted-foreground">Agent: {lead.assigned_agent}</p>
        )}

        {/* Action buttons — stacked vertically so nothing bleeds */}
        {(canAdvance || canClose) && (
          <div
            className="flex flex-col gap-1 pt-2 border-t border-border"
            onClick={e => e.stopPropagation()}
          >
            {canAdvance && (() => {
              const Icon = formStage?.icon || ArrowRight;
              const label = formStage?.label || stage.actionLabel;
              return (
                <>
                  <Button
                    size="sm"
                    className="w-full h-8 text-xs justify-center"
                    disabled={isAdvancing}
                    onClick={() => onAdvance(lead, stage.nextStage)}
                  >
                    {isAdvancing ? "..." : <><Icon className="w-3 h-3 mr-1.5" />{label}</>}
                  </Button>
                  {lead.status === "in_person_complete" && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="w-full h-8 text-xs justify-center text-amber-700 border-amber-300 hover:bg-amber-50"
                      disabled={isAdvancing}
                      onClick={() => onSkipTour(lead)}
                    >
                      <SkipForward className="w-3 h-3 mr-1.5" />Skip Tour → Record Decision
                    </Button>
                  )}
                </>
              );
            })()}
            {canClose && (
              <Button
                variant="ghost"
                size="sm"
                className="w-full h-7 text-xs text-destructive hover:text-destructive hover:bg-destructive/10"
                onClick={() => onCloseLost(lead)}
              >
                <X className="w-3 h-3 mr-1" />Close Lost
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}