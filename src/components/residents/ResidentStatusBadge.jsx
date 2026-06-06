import React from "react";
import { Badge } from "@/components/ui/badge";
import { getPlacementStatus } from "@/lib/placementStatus";

/**
 * Displays placement status (placed/unplaced) derived from assignments.
 * NOT the resident.status field (which is for lifecycle: active/inactive/discharged).
 */
export default function ResidentStatusBadge({ assignments }) {
  const placementStatus = getPlacementStatus(assignments);
  
  const config = {
    placed: { label: "Placed", variant: "default" },
    unplaced: { label: "Unplaced", variant: "outline" }
  };
  
  const c = config[placementStatus] || config.unplaced;
  
  return <Badge variant={c.variant}>{c.label}</Badge>;
}