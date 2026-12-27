import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { canEditResidentRecordFields, RESIDENT_RECORD_EDIT_BLOCKED_ROLES, canEditPCP } from "@/lib/permissions";

const root = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

describe("resident record edit buttons follow the database lock (20261227063000)", () => {
  it("IT and Home Admin cannot edit; every seat the database allows can", () => {
    expect([...RESIDENT_RECORD_EDIT_BLOCKED_ROLES].sort()).toEqual(["home_admin", "it_department"]);
    for (const r of ["resident_services_coordinator", "accounting_manager", "executive_director", "app_manager", "office_manager", "home_director", "compliance_manager"]) {
      expect(canEditResidentRecordFields(r)).toBe(true);
    }
  });
  it("the blocked seats were the only canEditPCP seats outside the database's resident-change list", () => {
    const sql = read("supabase/migrations/20261227063000_resident_records_change_roles.sql");
    const db = new Set(sql.match(/can_change_resident_records\(\)[\s\S]*?array\[([^\]]+)\]/)[1].match(/'([a-z_]+)'/g).map((x) => x.replace(/'/g, "")));
    const outside = ["app_manager","it_department","executive_director","office_manager","compliance_manager","home_admin","home_director","resident_services_coordinator","accounting_manager","home_overseer"]
      .filter((r) => canEditPCP(r, "user") && !db.has(r)).sort();
    expect(outside).toEqual(["home_admin", "home_overseer", "it_department"]); // home_overseer: open question, not hidden here
  });
  it("PCP, dentist, language and alerts screens use the gate", () => {
    for (const f of ["PCPSection", "DentistSection", "LanguageMobilitySection", "ResidentAlertsTab"]) {
      expect(read(`src/components/residents/${f}.jsx`)).toContain("canEditResidentRecordFields");
    }
  });
});
