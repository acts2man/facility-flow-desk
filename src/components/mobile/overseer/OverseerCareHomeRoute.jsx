// The /care-home route for the Administrator Overseer only (AuthenticatedRoutes picks this for home_overseer and nobody else).
// Phone, and no home in the address (no ?id=, ?facility_id= or ?practice=): her My Homes list.
// Anything else: the care-home page exactly as before.
import React from "react";
import { useLocation } from "react-router-dom";
import { useIsMobile } from "@/hooks/use-mobile";
import CareHomeDetail from "@/pages/CareHomeDetail";
import MobileOverseerMyHomes from "./MobileOverseerMyHomes";

export default function OverseerCareHomeRoute() {
  const location = useLocation();
  const isMobile = useIsMobile();
  const params = new URLSearchParams(location.search || "");
  const homeChosen = params.has("id") || params.has("facility_id") || params.has("practice");
  if (isMobile && !homeChosen) return <MobileOverseerMyHomes />;
  return <CareHomeDetail />;
}
