import React from "react";
import { useNavigate } from "react-router-dom";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { User, Trash2 } from "lucide-react";
import { differenceInHours } from "date-fns";

const CARE_COLORS = {
  low: "bg-emerald-50 text-emerald-700",
  medium: "bg-amber-50 text-amber-700",
  high: "bg-orange-50 text-orange-700",
  dementia: "bg-purple-50 text-purple-700",
  palliative: "bg-red-50 text-red-700",
};

export default function PlacedCard({ lead, decision, onConvert, canDelete, onDelete }) {
  const navigate = useNavigate();
  const slaHours = 4;
  const hoursSinceAccepted = decision?.created_date ? differenceInHours(new Date(), new Date(decision.created_date)) : 0;
  const isBreached = hoursSinceAccepted > slaHours;

  return (
    <Card className={`p-3 ${isBreached ? "border-red-400 bg-red-50" : "bg-white"}`}>
      <div className="space-y-2">
        <div className="flex items-start gap-2">
          <div className="w-6 h-6 rounded-full bg-primary/10 flex items-center justify-center shrink-0 mt-0.5">
            <User className="w-3 h-3 text-primary" />
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold truncate">{lead.first_name} {lead.last_name}</p>
            <div className="flex items-center gap-1 mt-0.5 flex-wrap">
              {lead.care_level && (
                <Badge variant="outline" className={`text-xs capitalize ${CARE_COLORS[lead.care_level] || ""}`}>
                  {lead.care_level}
                </Badge>
              )}
              {lead.date_of_birth && (
                <span className="text-xs text-muted-foreground">DOB {lead.date_of_birth}</span>
              )}
            </div>
            {lead.assigned_agent && (
              <p className="text-xs text-muted-foreground mt-0.5">Agent: {lead.assigned_agent}</p>
            )}
          </div>
          {canDelete && (
            <button
              type="button"
              onClick={() => onDelete?.(lead)}
              title="Remove from pipeline"
              aria-label="Remove from pipeline"
              className="shrink-0 -mr-1 -mt-1 p-1 rounded text-muted-foreground/50 hover:text-destructive hover:bg-destructive/10 transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {isBreached && (
          <div className="text-xs text-red-700 font-semibold bg-red-100 px-2 py-1 rounded">
            ⚠️ SLA Breached ({hoursSinceAccepted}h)
          </div>
        )}

        <Button
          size="sm"
          onClick={() => onConvert(lead)}
          className="w-full bg-primary hover:bg-primary/90 text-xs"
        >
          Convert to Resident
        </Button>
      </div>
    </Card>
  );
}