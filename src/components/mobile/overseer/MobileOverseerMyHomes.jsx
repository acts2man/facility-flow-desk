// Administrator Overseer: the phone "My Homes" tab. The tab opens /care-home with no home chosen; on a phone the care-home page
// would otherwise say "Care home not found." This lists her homes (from overseer_portal_my_access(), the same list the care-home
// page checks her against) and Practice Home, each a 48px link to /care-home?facility_id=... or ?practice=1.
import React from "react";
import { Loader2 } from "lucide-react";
import { useOverseerAccess } from "@/hooks/useOverseerAccess";
import { overseerHomeLinks } from "@/lib/overseerAccess";
import { PRACTICE_HOME_LABEL, PRACTICE_HOME_PATH } from "@/lib/myHomesNav";
import OverseerLinkCard from "./OverseerLinkCard";

export default function MobileOverseerMyHomes() {
  const { loading, access } = useOverseerAccess();
  if (loading) {
    return (
      <div className="flex justify-center py-16" role="status" aria-label="Loading">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }
  const links = overseerHomeLinks(access);
  return (
    <div className="space-y-3">
      <h1 className="text-xl font-bold text-foreground">My Homes</h1>
      {links.length === 0 && !access?.practice_access && (
        <p className="text-sm text-muted-foreground">No homes are assigned to you yet.</p>
      )}
      {links.map((h) => <OverseerLinkCard key={h.facility_id} to={h.to} testId="overseer-my-home">{h.label}</OverseerLinkCard>)}
      {access?.practice_access && (
        <OverseerLinkCard to={PRACTICE_HOME_PATH} testId="overseer-practice-link">{PRACTICE_HOME_LABEL}</OverseerLinkCard>
      )}
    </div>
  );
}
