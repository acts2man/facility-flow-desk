import React from "react";
import FacilityDocuments from "@/components/carehome/operations/FacilityDocuments";

// Company Filings: the company's formation and state paperwork (Articles of Organization, Statement of Information,
// EIN letter, operating agreement, and what was submitted to CDSS to set up the company or home). facility_document rows
// of entity_type 'company_filing'. Same gate as Taxes: can_use_facility_ops_records() seats only, enforced by the database
// (facility_document_company_filing_access and the facility-documents folder <facility_id>/company_filing/).
export const COMPANY_FILING_DOCUMENT_TYPES = [
  "articles_of_organization", "statement_of_information", "ein_letter", "operating_agreement",
  "cdss_application", "correspondence", "other",
];
// The W-9 has its own tab (W9Tab); it is the same private entity_type, so it is kept out of this list.
const FILINGS_ONLY = COMPANY_FILING_DOCUMENT_TYPES;

export default function CompanyFilingsTab({ careHome }) {
  const facilityId = careHome?.facility_id || null;
  if (!facilityId) {
    return <p className="text-sm text-muted-foreground py-6 text-center">This home is not linked to a facility.</p>;
  }
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        Upload this home&apos;s company filings here: Articles of Organization, Statement of Information, EIN letter,
        operating agreement and the paperwork submitted to CDSS. Only accounting and leadership can open this tab.
      </p>
      <FacilityDocuments
        facilityId={facilityId}
        entityType="company_filing"
        documentTypes={COMPANY_FILING_DOCUMENT_TYPES}
        onlyTypes={FILINGS_ONLY}
        title="Company Filings"
        emptyText="No company filings uploaded for this home yet."
      />
    </div>
  );
}
