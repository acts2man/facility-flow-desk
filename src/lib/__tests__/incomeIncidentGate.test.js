import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { INCIDENT_REPORT_ROLES, INCOME_PATHWAY_ROLES, canViewIncidentReports, canManageIncomePathways } from "@/lib/permissions";

const sql = fs.readFileSync("supabase/migrations/20261217050000_income_pathway_incident_role_gate.sql", "utf8");
const listIn = (fn) => {
  const body = sql.slice(sql.indexOf(`function public.${fn}`));
  return [...body.slice(0, body.indexOf("$$;", 10)).match(/in \(([^)]*)\)/)[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
};

describe("income pathway and incident report role gates", () => {
  it("client lists match the migration", () => {
    expect([...INCIDENT_REPORT_ROLES].sort()).toEqual(listIn("can_use_incident_reports"));
    expect([...INCOME_PATHWAY_ROLES].sort()).toEqual(listIn("can_manage_income_pathways"));
  });
  it("owner's lists", () => {
    for (const r of ["home_director", "compliance_manager", "executive_director", "app_manager", "office_manager", "home_overseer"]) expect(canViewIncidentReports(r)).toBe(true);
    for (const r of ["caregiver", "placement_agent", "accounting_manager", "resident_services_coordinator"]) expect(canViewIncidentReports(r)).toBe(false);
    for (const r of ["resident_services_coordinator", "accounting_manager", "executive_director", "app_manager", "office_manager"]) expect(canManageIncomePathways(r)).toBe(true);
    for (const r of ["home_director", "compliance_manager", "caregiver", "placement_agent"]) expect(canManageIncomePathways(r)).toBe(false);
  });
  it("migration drops nothing and revokes anon", () => {
    expect(/drop (policy|table)/i.test(sql)).toBe(false);
    expect(sql.match(/revoke all on function/g).length).toBe(3);
  });
});
