import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { ENTITY_TYPES, DOCUMENT_TYPES, DOCUMENT_TYPES_BY_ENTITY, entityTypeLabel, documentTypeLabel } from "@/lib/facilityDocumentsData";
import { OFFICE_TAB_IDS } from "@/lib/officeFacility";

const sql = readFileSync("supabase/migrations/20270104060700_anthem_section_documents.sql", "utf8");
const page = readFileSync("src/pages/CareHomeDetail.jsx", "utf8");

describe("Anthem tab", () => {
  it("knows the entity and document types, matching the migration", () => {
    expect(ENTITY_TYPES).toContain("anthem");
    expect(entityTypeLabel("anthem")).toBe("Anthem");
    for (const t of ["business_associate_agreement", "anthem_contract"]) {
      expect(DOCUMENT_TYPES).toContain(t);
      expect(DOCUMENT_TYPES_BY_ENTITY.anthem).toContain(t);
      expect(sql).toContain(`'${t}'`);
      expect(documentTypeLabel(t)).not.toBe(t);
    }
    expect(sql).toContain("'w9'");
  });
  it("is gated by can_use_facility_ops_records on the table, the storage folder and the tab, and only on offices", () => {
    expect(sql).toContain("can_use_facility_ops_records()");
    expect(sql).toContain("as restrictive");
    expect(sql).toContain("(storage.foldername(name))[2] is distinct from 'anthem'");
    expect(page).toContain('t.id !== "anthem" || (isOfficeFacility(facility) && canViewFacilityOpsRecords(functionalRole))');
    expect(page).toContain('currentTab === "anthem" && isOfficeFacility(facility) && canViewFacilityOpsRecords(functionalRole)');
    expect(OFFICE_TAB_IDS).toContain("anthem");
  });
});
