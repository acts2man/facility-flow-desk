import React from "react";
import { Link } from "react-router-dom";
import { Building2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { placementApprovalMissing, PLACEMENT_APPROVAL_REQUIRED_MESSAGE } from "@/lib/restrictedPlacement";

// Lead card: place this lead at an outside facility (Placement > Outside Placements), or show where it was placed.
// The page does the work: /outside-placements?lead=<id> opens the new-placement form filled in from the lead, and the
// database checks the lead again (outside_placement_create). Rendered only for seats that can open Outside Placements.
export default function OutsidePlacementLeadAction({ lead, link }) {
  if (!lead) return null;
  if (link?.placement) {
    return (
      <Button asChild size="sm" variant="outline" className="border-violet-300 text-violet-800">
        <Link to="/outside-placements?tab=placements">
          <Building2 className="w-3.5 h-3.5 mr-1.5" />Outside placement: {link.placement.partner_name}
        </Link>
      </Button>
    );
  }
  if (lead.converted_resident_id || lead.status === "closed_lost") return null;
  if (placementApprovalMissing(lead)) {
    return (
      <Button size="sm" variant="outline" disabled title={PLACEMENT_APPROVAL_REQUIRED_MESSAGE}>
        <Building2 className="w-3.5 h-3.5 mr-1.5" />Place at outside facility (needs approval first)
      </Button>
    );
  }
  return (
    <Button asChild size="sm" variant="outline">
      <Link to={`/outside-placements?lead=${lead.id}`}>
        <Building2 className="w-3.5 h-3.5 mr-1.5" />Place at outside facility
      </Link>
    </Button>
  );
}
