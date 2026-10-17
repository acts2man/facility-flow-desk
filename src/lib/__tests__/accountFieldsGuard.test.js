import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { canAdministerUserAccounts, ACCOUNT_ADMIN_FUNCTIONAL_ROLES } from "@/lib/permissions";

// Only an account administrator may change a user's access settings. Client
// twin of public.can_administer_user_accounts(); the trigger is the enforcement.
describe("canAdministerUserAccounts", () => {
  it("platform admin or primary app_manager only (option A)", () => {
    expect(canAdministerUserAccounts("admin", "executive_director")).toBe(true);
    expect(canAdministerUserAccounts("admin", null)).toBe(true);
    expect(canAdministerUserAccounts("user", "app_manager")).toBe(true);
    for (const role of ["executive_director", "office_manager", "compliance_manager", "accounting_manager",
      "resident_services_coordinator", "placement_agent", "home_director", "home_admin", "it_department", "caregiver", null]) {
      expect(canAdministerUserAccounts("user", role), String(role)).toBe(false);
    }
  });
  it("widening is one set entry", () => {
    expect([...ACCOUNT_ADMIN_FUNCTIONAL_ROLES]).toEqual(["app_manager"]);
  });
});

describe("account-fields guard migration", () => {
  const sql = fs.readFileSync(path.resolve(__dirname, "../../../supabase/migrations/20261009030049_guard_user_account_fields.sql"), "utf8");
  const GUARDED = ["is_active", "approval_status", "approved_by", "approved_at", "denial_reason", "departments",
    "department", "tab_access", "inbox_email", "mfa_required", "exclude_from_task_assignment"];

  it("refuses an UPDATE of every guarded column", () => {
    for (const col of GUARDED) expect(sql, col).toContain(`new.${col} is distinct from old.${col}`);
    expect(sql).toMatch(/before insert or update on public\.user_profile/);
  });
  it("the predicate's functional-role list matches the client set", () => {
    const m = /fa\.assigned_role = any \(array\[([^\]]*)\]\)/.exec(sql);
    expect(m).not.toBeNull();
    const roles = m[1].split(",").map((s) => s.trim().replace(/'/g, "")).filter(Boolean);
    expect(roles).toEqual([...ACCOUNT_ADMIN_FUNCTIONAL_ROLES]);
  });
  it("does not touch RLS policies, table grants or sign-up defaults", () => {
    expect(/\b(create|alter)\s+policy\b/i.test(sql)).toBe(false);
    expect(/\b(grant|revoke)\b[^;]*\bon\s+(table\s+)?public\.user_profile\b/i.test(sql)).toBe(false);
    expect(/handle_new_auth_user/.test(sql.replace(/^--.*$/gm, ""))).toBe(false);
    expect(/alter\s+(table|column)[^;]*\bdefault\b/i.test(sql)).toBe(false);
  });
});
