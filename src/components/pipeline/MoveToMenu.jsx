import React from "react";
import { MoveRight, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent,
  DropdownMenuItem, DropdownMenuSeparator, DropdownMenuLabel,
} from "@/components/ui/dropdown-menu";
import { MAIN_STAGES, SIDE_LANES, normalizeStatus } from "@/lib/assessmentPipeline";

// Phone-friendly "Move to…" menu — the tap equivalent of drag-drop. Lists the
// main columns (excluding the lead's current one) and, separated below, the two
// side lanes. Selecting a side lane routes through onMoveLane so a reason can be
// collected before the move completes.
export default function MoveToMenu({ lead, onMoveStage, onMoveLane }) {
  const current = normalizeStatus(lead.status);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="h-9 px-2.5 text-xs" onClick={(e) => e.stopPropagation()}>
          <MoveRight className="w-3.5 h-3.5 mr-1" />Move<ChevronDown className="w-3 h-3 ml-0.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52" onClick={(e) => e.stopPropagation()}>
        <DropdownMenuLabel className="text-xs">Move to stage</DropdownMenuLabel>
        {MAIN_STAGES.filter((s) => s.key !== current).map((s) => (
          <DropdownMenuItem key={s.key} className="text-sm" onClick={() => onMoveStage(lead, s.key)}>
            {s.label}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs">Side lanes</DropdownMenuLabel>
        {SIDE_LANES.filter((s) => s.key !== current).map((s) => (
          <DropdownMenuItem key={s.key} className="text-sm" onClick={() => onMoveLane(lead, s.key)}>
            {s.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
