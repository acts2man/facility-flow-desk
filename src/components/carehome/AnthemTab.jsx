import React from "react";
import FacilityDocuments from "@/components/carehome/operations/FacilityDocuments";

// Anthem: contract and compliance papers for the Anthem program, filed on a company office (the main office).
// facility_document rows of entity_type 'anthem'. Same gate as Company Filings: can_use_facility_ops_records() seats only,
// enforced by the database (facility_document_anthem_access and the facility-documents folder <facility_id>/anthem/).
export const ANTHEM_DOCUMENT_TYPES = [
  "business_associate_agreement", "anthem_contract", "service_agreement", "correspondence", "other",
];

export default function AnthemTab({ careHome }) {
  const facilityId = careHome?.facility_id || null;
  if (!facilityId) {
    return <p className="text-sm text-muted-foreground py-6 text-center">This office is not linked to a facility.</p>;
  }
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        Upload Anthem papers here: agreements, business associate agreements, correspondence. Only accounting and
        leadership can open this tab. A file kept here is a copy on file, not a record that an agreement is signed.
      </p>
      <FacilityDocuments
        facilityId={facilityId}
        entityType="anthem"
        documentTypes={ANTHEM_DOCUMENT_TYPES}
        onlyTypes={ANTHEM_DOCUMENT_TYPES}
        title="Anthem"
        emptyText="No Anthem documents uploaded yet."
      />
    </div>
  );
}
