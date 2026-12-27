import { describe, it, expect } from "vitest";
import fs from "node:fs";

const sql = fs.readFileSync("supabase/migrations/20261227063000_resident_records_change_roles.sql", "utf8");
const rollback = fs.readFileSync("supabase/rollbacks/20261227063000_rollback_resident_records_change_roles.sql", "utf8");
const TABLES = ["resident","resident_alert","bed_lease_facility","resident_billing_flag","insurance_policy","resident_hold_event","assignment","bed","room","facility","care_home","facility_document","resident_document"];

describe("resident records change roles (Q38)", () => {
  it("one policy per command on all 13 tables; read keeps the existing gate", () => {
    for (const t of TABLES) {
      expect(sql).toContain(`create policy ${t}_select_roles on public.${t} for select to authenticated using ((select public.can_file_incident_report()))`);
      for (const c of ["insert", "update", "delete"]) expect(sql).toContain(`create policy ${t}_${c}_roles on public.${t} for ${c} to authenticated`);
    }
  });
  it("billing flags and insurance: accounting, resident services and executives only", () => {
    const m = sql.match(/can_change_resident_finance\(\)[\s\S]*?array\[(.*?)\]/);
    expect(m[1]).toBe("'resident_services_coordinator','accounting_manager','executive_director','app_manager'");
  });
  it("overseers get only the carve-outs: documents, assignments, beds, homes", () => {
    for (const f of ["can_add_resident_documents", "can_change_placement_records", "can_change_home_records"]) {
      expect(sql).toMatch(new RegExp(`${f}\\(\\)[\\s\\S]*?'home_overseer'`));
    }
    expect(sql).not.toMatch(/can_change_resident_records\(\)[\s\S]{0,400}'home_overseer'\]\)/);
  });
  it("backup roles count and definer functions revoke anon", () => {
    expect(sql).toContain("additional_roles");
    expect(sql).toContain("revoke all on function public.records_role_in(text[]) from public, anon");
  });
  it("rollback restores the single gate policy", () => {
    expect(rollback).toContain("create policy authenticated_all on public.resident ");
    expect(rollback).toContain("drop function if exists public.records_role_in(text[])");
  });
});
