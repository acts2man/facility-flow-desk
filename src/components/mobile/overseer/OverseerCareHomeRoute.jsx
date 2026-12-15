// The /care-home route for the Administrator Overseer only (AuthenticatedRoutes picks this for home_overseer and nobody else).
// No home in the address (no ?id=, ?facility_id= or ?practice=): her My Homes list, on a phone AND on a computer.
// ("Back to My Homes" opens /care-home with no home; on a computer that used to show "Care home not found." with a
// back button that led to the same page.) Anything else: the care-home page exactly as before.
import React from "react";
import { useLocation } from "react-router-dom";
import CareHomeDetail from "@/pages/CareHomeDetail";
import MobileOverseerMyHomes from "./MobileOverseerMyHomes";

export default function OverseerCareHomeRoute() {
  const location = useLocation();
  const params = new URLSearchParams(location.search || "");
  const homeChosen = params.has("id") || params.has("facility_id") || params.has("practice");
  if (!homeChosen) return <MobileOverseerMyHomes />;
  return <CareHomeDetail />;
}
