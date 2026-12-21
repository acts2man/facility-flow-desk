import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { ENTITY_TYPES, DOCUMENT_TYPES, DOCUMENT_TYPES_BY_ENTITY, entityTypeLabel, documentTypeLabel } from "@/lib/facilityDocumentsData";

const sql = readFileSync("supabase/migrations/20261221223000_company_filings_tab.sql", "utf8");
const page = readFileSync("src/pages/CareHomeDetail.jsx", "utf8");

describe("Company Filings tab", () => {
  it("knows the entity and document types, matching the migration", () => {
    expect(ENTITY_TYPES).toContain("company_filing");
    expect(entityTypeLabel("company_filing")).toBe("Company Filings");
    for (const t of ["articles_of_organization", "statement_of_information", "ein_letter", "operating_agreement", "cdss_application"]) {
      expect(DOCUMENT_TYPES).toContain(t);
      expect(DOCUMENT_TYPES_BY_ENTITY.company_filing).toContain(t);
      expect(sql).toContain(`'${t}'`);
      expect(documentTypeLabel(t)).not.toBe(t);
    }
  });
  it("is gated by can_use_facility_ops_records on the table, the storage folder and the tab", () => {
    expect(sql).toContain("can_use_facility_ops_records()");
    expect(sql).toContain("as restrictive");
    expect(sql).toContain("(storage.foldername(name))[2] is distinct from 'company_filing'");
    expect(page).toContain('t.id !== "company-filings" || canViewFacilityOpsRecords(functionalRole)');
    expect(page).toContain('currentTab === "company-filings" && canViewFacilityOpsRecords(functionalRole)');
  });
});
