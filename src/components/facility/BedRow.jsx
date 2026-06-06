import React from "react";
import { BedDouble, User, AlertCircle } from "lucide-react";
import { format } from "date-fns";
import { Badge } from "@/components/ui/badge";

export default function BedRow({ bed, resident, assignment }) {
  // Occupancy is purely derived from assignment presence, not bed.status
  const isOccupied = !!assignment;
  
  return (
    <div className="flex items-center justify-between py-2.5 px-4 hover:bg-muted/40 transition-colors">
      <div className="flex items-center gap-3 min-w-0">
        <BedDouble className="w-4 h-4 text-muted-foreground shrink-0" />
        <span className="text-sm font-medium text-foreground">{bed.bed_label}</span>
        {isOccupied ? (
          <Badge className="text-xs bg-primary/10 text-primary border-0">Occupied</Badge>
        ) : (
          <Badge variant="outline" className="text-xs text-muted-foreground">Vacant</Badge>
        )}
      </div>

      {resident && assignment ? (
        <div className="flex items-center gap-2 text-right">
          <div className="hidden sm:block text-right">
            <p className="text-sm font-medium text-foreground">{resident.first_name} {resident.last_name}</p>
            {assignment.start_date && (
              <p className="text-xs text-muted-foreground">
                Since {format(new Date(assignment.start_date), "MMM d, yyyy")}
              </p>
            )}
          </div>
          <div className="w-7 h-7 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
            <User className="w-3.5 h-3.5 text-primary" />
          </div>
        </div>
      ) : (
        <span className="text-xs text-muted-foreground italic">Vacant</span>
      )}
    </div>
  );
}