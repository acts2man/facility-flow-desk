import React from "react";
import FacilityDocuments from "@/components/carehome/operations/FacilityDocuments";

// Taxes: tax returns, state payments (for example the yearly $800 California LLC fee) and tax notices for this home's
// company. facility_document rows of entity_type 'tax'. Read and write are limited to canViewFacilityOpsRecords seats
// by the database (facility_document_tax_access and the facility-documents folder <facility_id>/tax/); the tab itself is
// hidden from everyone else in CareHomeDetail. Name each upload with its tax year so the list reads in order.
export const TAX_DOCUMENT_TYPES = ["tax_return", "tax_payment", "tax_notice", "correspondence", "other"];

export default function TaxesTab({ careHome }) {
  const facilityId = careHome?.facility_id || null;
  if (!facilityId) {
    return <p className="text-sm text-muted-foreground py-6 text-center">This home is not linked to a facility.</p>;
  }
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        Upload tax returns, tax payments and payment confirmations here. Put the tax year in the title, for example
        &quot;2026 LLC fee payment&quot;. Only accounting and leadership can open this tab.
      </p>
      <FacilityDocuments
        facilityId={facilityId}
        entityType="tax"
        documentTypes={TAX_DOCUMENT_TYPES}
        title="Taxes"
        emptyText="No tax documents uploaded for this home yet."
      />
    </div>
  );
}
