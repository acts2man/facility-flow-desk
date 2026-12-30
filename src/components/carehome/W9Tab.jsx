import React from "react";
import FacilityDocuments from "@/components/carehome/operations/FacilityDocuments";

// W-9: this home's W-9 form(s). A W-9 shows a tax ID, so it is stored as a facility_document of the private
// entity_type 'company_filing' (document_type 'w9'), the same table, storage folder and gate as Company Filings:
// can_use_facility_ops_records() seats only, enforced by the database. Keep a new W-9 as a new upload (older ones stay).
export const W9_DOCUMENT_TYPES = ["w9"];

export default function W9Tab({ careHome }) {
  const facilityId = careHome?.facility_id || null;
  if (!facilityId) {
    return <p className="text-sm text-muted-foreground py-6 text-center">This home is not linked to a facility.</p>;
  }
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        Upload this home&apos;s W-9 here. It shows a tax ID, so only accounting and leadership can open this tab.
      </p>
      <FacilityDocuments
        facilityId={facilityId}
        entityType="company_filing"
        documentTypes={W9_DOCUMENT_TYPES}
        onlyTypes={W9_DOCUMENT_TYPES}
        title="W-9"
        emptyText="No W-9 uploaded for this home yet."
      />
    </div>
  );
}
