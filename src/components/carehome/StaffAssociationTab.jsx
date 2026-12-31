import React from "react";
import FacilityDocuments from "@/components/carehome/operations/FacilityDocuments";
import ScheduledStaffCard from "@/components/carehome/ScheduledStaffCard";

// Staff Association: this home's staff association confirmations and LIC 500 personnel reports
// (facility_document, entity_type 'general'). It used to read the retired ComplianceTask table and always
// showed nothing. Each document names the worker it is about (facility_document.staff_id): required on upload, shown on the
// row with a link to the staff record, and listed in that worker's profile documents. The people working at the home are on the Staff tab.
export const STAFF_ASSOCIATION_DOCUMENT_TYPES = ["staff_association", "lic500"];

export default function StaffAssociationTab({ careHome }) {
  const facilityId = careHome?.facility_id || null;
  if (!facilityId) {
    return <p className="text-sm text-muted-foreground py-6 text-center">This home is not linked to a facility.</p>;
  }
  return (
    <div className="space-y-4">
    <ScheduledStaffCard careHome={careHome} />
    <FacilityDocuments
      facilityId={facilityId}
      entityType="general"
      documentTypes={STAFF_ASSOCIATION_DOCUMENT_TYPES}
      onlyTypes={STAFF_ASSOCIATION_DOCUMENT_TYPES}
      title="Staff association documents"
      workerPicker
      careHomeId={careHome?.id || null}
      emptyText="No staff association documents uploaded for this home yet."
    />
    </div>
  );
}
