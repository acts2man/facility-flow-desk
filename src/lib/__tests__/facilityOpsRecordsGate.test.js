// Care-home Operations records (migration 20261217020000_facility_ops_records_role_gate): the six open policies are
// narrowed behind two gate functions. Pins the migration's safety properties, that the client role list is the SQL
// twin, and who sees which Operations tab. Reads files and permissions.js only; the behaviour is proved by
// supabase/tests/facility_ops_records/01_local_pg16_proof.sql.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { FACILITY_OPS_RECORD_ROLES, canViewFacilityOpsRecords, canViewOperationsTab } from "@/lib/permissions";

const ROOT = path.resolve(__dirname, "../../..");
const SUFFIX = "_facility_ops_records_role_gate.sql";
const MIG_FILE = fs.readdirSync(path.join(ROOT, "supabase/migrations")).find((f) => f.endsWith(SUFFIX));
const MIG = fs.readFileSync(path.join(ROOT, "supabase/migrations", MIG_FILE), "utf8");
const STMTS = MIG.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const RB = fs.readFileSync(path.join(ROOT, "supabase/rollbacks", MIG_FILE.replace(SUFFIX, "_rollback" + SUFFIX)), "utf8");

const TABLES = ["facility_utility_account", "facility_insurance_policy", "facility_service_contract", "facility_maintenance", "facility_association", "partner_facility"];

describe("migration", () => {
  it("alters each open policy in place and drops nothing", () => {
    for (const t of TABLES) expect(STMTS).toMatch(new RegExp(`alter policy \\w+ on public\\.${t}\\s+using \\(\\(select public\\.can_use_facility_ops_records\\(\\)\\)\\)`));
    expect(STMTS).not.toMatch(/drop policy|drop table|delete from|truncate/i);
  });
  it("gives resident_services_coordinator read-only access on exactly three tables", () => {
    const sel = [...STMTS.matchAll(/create policy \w+ on public\.(\w+)\s+for select/g)].map((m) => m[1]).sort();
    expect(sel).toEqual(["facility_insurance_policy", "facility_utility_account", "partner_facility"]);
  });
  it("revokes public and anon on both gate functions, fixes search_path", () => {
    expect(STMTS).toMatch(/revoke all on function public\.can_use_facility_ops_records\(\) from public, anon/);
    expect(STMTS).toMatch(/revoke all on function public\.can_read_facility_ops_reserve_records\(\) from public, anon/);
    expect((STMTS.match(/set search_path = public, pg_temp/g) ?? []).length).toBe(2);
  });
  it("lists in SQL exactly the roles the client lists", () => {
    const m = STMTS.match(/fa\.assigned_role in \(([^)]*)\)/);
    const sql = [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]).sort();
    expect(sql).toEqual([...FACILITY_OPS_RECORD_ROLES].sort());
  });
  it("has a rollback restoring true / true", () => {
    for (const t of TABLES) expect(RB).toMatch(new RegExp(`on public\\.${t} using \\(true\\) with check \\(true\\)`));
  });
});

describe("Operations tabs by role", () => {
  const TABS = ["utilities", "insurance", "services", "maintenance", "associations"];
  it("shows the five tabs to the six seats only", () => {
    for (const r of FACILITY_OPS_RECORD_ROLES) for (const t of TABS) expect(canViewOperationsTab(t, r)).toBe(true);
    for (const r of ["resident_services_coordinator", "placement_agent", "caregiver", "home_overseer", "it_department", null, undefined])
      for (const t of TABS) expect(canViewOperationsTab(t, r)).toBe(false);
    expect(canViewFacilityOpsRecords("home_director")).toBe(true);
  });
});
