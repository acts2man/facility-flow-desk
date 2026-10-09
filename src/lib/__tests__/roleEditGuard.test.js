import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { canEditUserRoles } from "@/lib/permissions";

// Only an administrator may change a user's role or email. Client twin of the
// database's public.is_role_admin(); the guard triggers are the enforcement.
describe("canEditUserRoles", () => {
  it("platform admin or primary app_manager only", () => {
    expect(canEditUserRoles("admin", "executive_director")).toBe(true);
    expect(canEditUserRoles("user", "app_manager")).toBe(true);
    expect(canEditUserRoles("admin", null)).toBe(true);
    for (const role of ["executive_director", "office_manager", "compliance_manager", "accounting_manager",
      "resident_services_coordinator", "placement_agent", "home_director", "home_admin", "it_department", "caregiver", null]) {
      expect(canEditUserRoles("user", role), String(role)).toBe(false);
    }
  });
});

describe("guard migration", () => {
  const sql = fs.readFileSync(path.resolve(__dirname, "../../../supabase/migrations/20261009021721_guard_role_and_email_edits.sql"), "utf8");
  it("guards exactly the role and email fields on both tables", () => {
    expect(sql).toMatch(/new\.role is distinct from old\.role/);
    expect(sql).toMatch(/new\.email is distinct from old\.email/);
    expect(sql).toMatch(/new\.is_admin is distinct from old\.is_admin/);
    expect(sql).toMatch(/new\.assigned_role is distinct from old\.assigned_role/);
    expect(sql).toMatch(/new\.additional_roles is distinct from old\.additional_roles/);
    expect(sql).toMatch(/new\.user_email is distinct from old\.user_email/);
    expect(sql).toMatch(/before insert or update or delete on public\.user_profile/);
    expect(sql).toMatch(/Only an administrator can remove a user/);
    expect(sql).toMatch(/before insert or update or delete on public\.functional_assignment/);
  });
  it("does not touch RLS policies or grants on those tables", () => {
    expect(/\b(create|alter)\s+policy\b/i.test(sql)).toBe(false);
    expect(/\b(grant|revoke)\b[^;]*\bon\s+(table\s+)?public\.(user_profile|functional_assignment)\b/i.test(sql)).toBe(false);
  });
});
