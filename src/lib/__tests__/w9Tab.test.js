import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { DOCUMENT_TYPES, DOCUMENT_TYPES_BY_ENTITY, documentTypeLabel } from "@/lib/facilityDocumentsData";
import { OFFICE_TAB_IDS } from "@/lib/officeFacility";

const sql = readFileSync("supabase/migrations/20261231234500_facility_w9_document_type.sql", "utf8");
const page = readFileSync("src/pages/CareHomeDetail.jsx", "utf8");

describe("W-9 tab", () => {
  it("adds the w9 type to the private company_filing entity and the migration", () => {
    expect(DOCUMENT_TYPES).toContain("w9");
    expect(DOCUMENT_TYPES_BY_ENTITY.company_filing).toContain("w9");
    expect(documentTypeLabel("w9")).toBe("W-9");
    expect(sql).toContain("'w9'");
  });
  it("is gated like Company Filings and shown on offices", () => {
    expect(page).toContain('t.id !== "w9" || canViewFacilityOpsRecords(functionalRole)');
    expect(page).toContain('currentTab === "w9" && canViewFacilityOpsRecords(functionalRole)');
    expect(OFFICE_TAB_IDS).toContain("w9");
  });
  it("re-types the Dropbox-imported W-9s and shows same-company homes read-only", () => {
    expect(sql).toContain("title like 'W-9 - %(Dropbox import)'");
    const tab = readFileSync("src/components/carehome/W9Tab.jsx", "utf8");
    expect(tab).toContain("readOnly");
    expect(tab).toContain("llc_id");
  });
});
