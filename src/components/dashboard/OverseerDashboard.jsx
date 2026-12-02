// Administrator Overseer home screen (My Homes overseer portal).
// Contract: docs/overseer-portal/CONTRACT.md sections 1 and 8.
//   loading            -> small spinner
//   no access / closed -> a holding page with the message the database gives
//   open               -> Today for all of her homes
import React from "react";
import { Clock } from "lucide-react";
import { useOverseerAccess } from "@/hooks/useOverseerAccess";
import { Link } from "react-router-dom";
import { holdingMessage, overseerHomeLinks } from "@/lib/overseerAccess";
import OverseerToday from "@/components/overseer/OverseerToday";

export default function OverseerDashboard() {
  const { loading, access } = useOverseerAccess();

  if (loading) {
    return (
      <div className="flex justify-center py-24" role="status" aria-label="Loading">
        <div className="w-7 h-7 border-4 border-primary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (!access || !access.portal_open) {
    return (
      <div className="max-w-xl mx-auto text-center py-20 px-4">
        <Clock className="w-10 h-10 text-muted-foreground/40 mx-auto mb-4" />
        <h1 className="text-xl font-semibold text-foreground mb-2">My Homes</h1>
        <p className="text-sm text-muted-foreground">{holdingMessage(access)}</p>
        {overseerHomeLinks(access).length > 0 && (
          <div className="mt-6 text-left space-y-2">
            <p className="text-xs text-muted-foreground">
              You can fill in this week's Walkthrough now. It is saved as a draft until your portal opens.
            </p>
            {overseerHomeLinks(access).map((h) => (
              <Link key={h.facility_id} to={h.to} className="block rounded-lg border p-3 text-sm font-medium hover:bg-muted/50">
                {h.label}
              </Link>
            ))}
          </div>
        )}
        {access?.practice_access && (
          <p className="text-xs text-muted-foreground mt-4">
            You can try the Practice Home from the My Homes menu while you wait.
          </p>
        )}
      </div>
    );
  }

  return <OverseerToday facilityId={null} isPractice={false} />;
}
