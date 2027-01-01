import React from "react";
import FacilityDocuments from "@/components/carehome/operations/FacilityDocuments";
import { useAuth } from "@/lib/AuthContext";
import { isOverseerRole } from "@/lib/overseerAccess";
import HomeMenuCycle from "@/components/carehome/HomeMenuCycle";
import HomeCookScreen from "@/components/carehome/HomeCookScreen";

// Meals & Diet Menus: this home's menu and diet-order documents (facility_document, entity_type 'general').
// It used to read the retired ComplianceTask table and always showed nothing. An overseer views only:
// facility_document_overseer_home_lock refuses her inserts, so she gets no Upload / Delete buttons.
export const MEAL_DOCUMENT_TYPES = ["meal_plan", "diet_order"];

export default function MealsTab({ careHome }) {
  const { functionalRole } = useAuth();
  const facilityId = careHome?.facility_id || null;
  if (!facilityId) {
    return <p className="text-sm text-muted-foreground py-6 text-center">This home is not linked to a facility.</p>;
  }
  return (
    <>
    <HomeCookScreen facilityId={facilityId} />
    <HomeMenuCycle />
    <FacilityDocuments
      facilityId={facilityId}
      entityType="general"
      documentTypes={MEAL_DOCUMENT_TYPES}
      onlyTypes={MEAL_DOCUMENT_TYPES}
      title="Meals & diet menus"
      emptyText="No menus or diet orders uploaded for this home yet."
      readOnly={isOverseerRole(functionalRole)}
    />
    </>
  );
}
