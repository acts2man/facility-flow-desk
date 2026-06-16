import React from "react";
import { useNavigate } from "react-router-dom";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { User, Building2, Trash2 } from "lucide-react";
import { differenceInHours, parseISO, format } from "date-fns";

export default function PendingActivationCard({ resident, assignment, room, facility, activationScore, onActivate, canDelete, onDelete }) {
  const navigate = useNavigate();
  const slaHours = 24;
  const moveInDate = assignment?.start_date ? parseISO(assignment.start_date) : null;
  const hoursSinceMoveIn = moveInDate ? differenceInHours(new Date(), moveInDate) : 0;
  const isBreached = hoursSinceMoveIn > slaHours;

  return (
    <Card className={`p-3 ${isBreached ? "border-red-400 bg-red-50" : "bg-white"}`}>
      <div className="space-y-2">
        <div className="flex items-start gap-2">
          <div className="w-6 h-6 rounded-full bg-primary/10 flex items-center justify-center shrink-0 mt-0.5">
            <User className="w-3 h-3 text-primary" />
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold truncate">{resident.first_name} {resident.last_name}</p>
            <div className="flex items-center gap-1 mt-0.5 text-xs text-muted-foreground">
              <Building2 className="w-3 h-3" />
              <span className="truncate">{facility?.name || "—"}</span>
            </div>
            {moveInDate && (
              <p className="text-xs text-muted-foreground mt-0.5">
                Moved in: {format(moveInDate, "MMM d, yyyy")}
              </p>
            )}
          </div>
          {canDelete && (
            <button
              type="button"
              onClick={() => onDelete?.(resident)}
              title="Remove from pipeline"
              aria-label="Remove from pipeline"
              className="shrink-0 -mr-1 -mt-1 p-1 rounded text-muted-foreground/50 hover:text-destructive hover:bg-destructive/10 transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-2">
          <Badge 
            className={`text-xs font-semibold ${
              activationScore >= 100 
                ? "bg-emerald-100 text-emerald-700" 
                : "bg-amber-100 text-amber-700"
            }`}
          >
            {activationScore}% Complete
          </Badge>
          {hoursSinceMoveIn > 0 && (
            <span className="text-xs text-muted-foreground">
              {Math.round(hoursSinceMoveIn)}h since move-in
            </span>
          )}
        </div>

        {isBreached && (
          <div className="text-xs text-red-700 font-semibold bg-red-100 px-2 py-1 rounded">
            ⚠️ SLA Breached ({hoursSinceMoveIn}h)
          </div>
        )}

        <Button
          size="sm"
          onClick={() => onActivate(resident.id)}
          className="w-full bg-primary hover:bg-primary/90 text-xs"
        >
          Activate
        </Button>
      </div>
    </Card>
  );
}