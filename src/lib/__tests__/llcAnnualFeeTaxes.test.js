import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { ENTITY_TYPES, DOCUMENT_TYPES, DOCUMENT_TYPES_BY_ENTITY, entityTypeLabel, documentTypeLabel } from "@/lib/facilityDocumentsData";
import { FACILITY_OPS_RECORD_ROLES } from "@/lib/permissions";

const sql = readFileSync("supabase/migrations/20261218052200_llc_annual_fee_tasks_and_taxes_tab.sql", "utf8");
const page = readFileSync("src/pages/CareHomeDetail.jsx", "utf8");

describe("Taxes tab", () => {
  it("knows the tax entity and document types, matching the migration", () => {
    expect(ENTITY_TYPES).toContain("tax");
    expect(entityTypeLabel("tax")).toBe("Taxes");
    for (const t of ["tax_return", "tax_payment", "tax_notice"]) {
      expect(DOCUMENT_TYPES).toContain(t);
      expect(sql).toContain(`'${t}'`);
      expect(documentTypeLabel(t)).not.toBe(t);
    }
    expect(DOCUMENT_TYPES_BY_ENTITY.tax).toContain("tax_payment");
  });
  it("is gated by the same seats as the database (can_use_facility_ops_records)", () => {
    expect(sql).toContain("can_use_facility_ops_records()");
    expect(sql).toContain("as restrictive");
    expect(sql).toContain("(storage.foldername(name))[2] is distinct from 'tax'");
    expect(page).toContain('t.id !== "taxes" || canViewFacilityOpsRecords(functionalRole)');
    expect(FACILITY_OPS_RECORD_ROLES.has("home_overseer")).toBe(false);
    expect(FACILITY_OPS_RECORD_ROLES.has("caregiver")).toBe(false);
  });
});

describe("yearly LLC fee task", () => {
  it("launches on the first Monday work day of January, never Jan 1, due April 1", () => {
    expect(sql).toContain("while extract(isodow from d) <> 1");
    expect(sql).toContain("d = make_date(p_year, 1, 1) or not public.is_work_day(d)");
    expect(sql).toContain("make_date(v_year, 4, 1)");
  });
  it("makes one task per active LLC (sole proprietors left out) and is idempotent", () => {
    expect(sql).toContain("c.status = 'active' and c.name !~* 'sole proprietor'");
    expect(sql).toContain("uq_task_llc_annual_fee_once");
    expect(sql).toContain("md5('llc_annual_fee:' || v_year || ':' || l.id)::uuid");
  });
  it("escalates to executives on the due date and writes no alert or email", () => {
    expect(sql).toContain("fa.assigned_role = 'executive_director'");
    expect(sql).toContain("llc_annual_fee_escalation");
    expect(sql).not.toMatch(/insert into public\.system_alert/);
    expect(sql).not.toMatch(/Troy/);
  });
  it("is not callable by signed-in logins", () => {
    expect(sql).toContain("revoke all on function public.generate_llc_annual_fee_tasks(boolean, date) from public, anon, authenticated;");
  });
});
