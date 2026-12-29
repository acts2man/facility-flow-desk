import { describe, it, expect } from "vitest";
import { canConvertToResident, canAccess } from "@/lib/permissions";

// canConvertToResident must mirror /activation/:residentId route access exactly:
// convert-to-resident redirects straight into the activation wizard, so anyone
// who cannot reach that route must not be able to start a conversion.
describe("canConvertToResident — aligned with /activation/:residentId access", () => {
  const probe = (fnRole, platformRole, additionalRoles = [], tabAccess = []) =>
    canAccess(fnRole, platformRole, "/activation/probe-resident", additionalRoles, tabAccess);

  it("INCLUDES placement_agent (owner decision 2026-12-28: agents convert and run activation)", () => {
    expect(canConvertToResident("placement_agent", "user")).toBe(true);
  });

  it("EXCLUDES accounting_manager (not in the activation route allow-list)", () => {
    expect(canConvertToResident("accounting_manager", "user")).toBe(false);
  });

  it("INCLUDES resident_services_coordinator", () => {
    expect(canConvertToResident("resident_services_coordinator", "user")).toBe(true);
  });

  it("INCLUDES blanket-grant roles", () => {
    for (const role of ["app_manager", "executive_director", "office_manager", "compliance_manager"]) {
      expect(canConvertToResident(role, "user")).toBe(true);
    }
  });

  it("INCLUDES platform admin with no functional role", () => {
    expect(canConvertToResident(null, "admin")).toBe(true);
  });

  it("EXCLUDES a bare platform user with no functional role", () => {
    expect(canConvertToResident(null, "user")).toBe(false);
  });

  it("INCLUDES any user whose tab_access grants the Placement tab", () => {
    expect(canConvertToResident("placement_agent", "user", [], ["Placement"])).toBe(true);
  });

  it("result is identical to the /activation/:residentId route check across roles", () => {
    const roles = [
      "placement_agent", "accounting_manager", "resident_services_coordinator",
      "app_manager", "executive_director", "office_manager", "compliance_manager",
      "caregiver", "home_admin", "home_director", "it_department", null,
    ];
    for (const role of roles) {
      for (const platformRole of ["user", "admin"]) {
        expect(canConvertToResident(role, platformRole)).toBe(probe(role, platformRole));
      }
    }
  });
});

import { canWriteLeads, canConvertLeadToResident, LEAD_WRITE_ROLES } from "@/lib/permissions";
import fs from "node:fs";
import path from "node:path";

// A conversion creates the resident and then updates the lead, so a seat that reaches the wizard but cannot write
// leads (Team Lead) must not start it: it would leave a resident with an unconverted lead.
describe("canConvertLeadToResident / canWriteLeads: twin of can_write_leads()", () => {
  it("Team Lead can open the wizard route but not convert a lead", () => {
    expect(canConvertToResident("compliance_manager", "user")).toBe(true);
    expect(canConvertLeadToResident("compliance_manager", "user")).toBe(false);
  });
  it("RSC, executives and Operations Manager still convert", () => {
    for (const r of ["resident_services_coordinator", "executive_director", "app_manager", "office_manager"]) {
      expect(canConvertLeadToResident(r, "user")).toBe(true);
    }
  });
  it("a backup role counts, and so does the Placement tab grant", () => {
    expect(canConvertLeadToResident("compliance_manager", "user", ["resident_services_coordinator"])).toBe(true);
    expect(canWriteLeads("accounting_manager", "user", ["placement_agent"])).toBe(true);
    expect(canWriteLeads("home_director", "user", [], ["Placement"])).toBe(true);
  });
  it("accounting, Home Director and Team Lead read leads only", () => {
    for (const r of ["accounting_manager", "home_director", "compliance_manager", "caregiver", "it_department"]) {
      expect(canWriteLeads(r, "user")).toBe(false);
    }
  });
  it("the role list equals the one in the migration", () => {
    const sql = fs.readFileSync(path.resolve(__dirname, "../../../supabase/migrations/20261227050000_lead_read_write_roles.sql"), "utf8");
    const m = sql.match(/can_write_leads\(\)[\s\S]*?array\[([^\]]+)\]/)[1].match(/'([a-z_]+)'/g).map((x) => x.replace(/'/g, ""));
    expect([...m].sort()).toEqual([...LEAD_WRITE_ROLES].sort());
  });
});
