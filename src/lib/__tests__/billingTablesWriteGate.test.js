// billing_profile / accounting_invoice / payer_alias: writes are gated server-side, reads deliberately are not.
// The cases worth pinning are the audit's conclusions, because they are what makes the change safe.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const MIG = fs.readFileSync(
  path.join(ROOT, "supabase/migrations/20261123033000_billing_tables_write_gate.sql"), "utf8");
const STMTS = MIG.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const TABLES = ["billing_profile", "accounting_invoice", "payer_alias"];

describe("the billing-table write gate", () => {
  it("replaces one FOR ALL policy with a read policy and three write policies, per table", () => {
    expect(STMTS).toMatch(/drop policy if exists authenticated_all/);
    expect(STMTS).toMatch(/for select to authenticated using \(true\)/);
    for (const cmd of ["for insert", "for update", "for delete"]) {
      expect(STMTS).toContain(cmd);
    }
    // the write policies all go through the one predicate
    expect((STMTS.match(/public\.can_write_billing_data\(\)/g) ?? []).length).toBeGreaterThanOrEqual(4);
    expect(STMTS).toMatch(/array\['billing_profile', 'accounting_invoice', 'payer_alias'\]/);
  });

  it("leaves reads exactly as they were", () => {
    // the SELECT policy's predicate is still literally true, i.e. identical to authenticated_all for reading
    expect(STMTS).toMatch(/for select to authenticated using \(true\)/);
    // and nothing revokes a table-level SELECT or touches a column privilege
    expect(STMTS).not.toMatch(/revoke\s+select/i);
    expect(STMTS).not.toMatch(/revoke\s+all\s+on\s+table/i);
  });

  it("says in the file why reads are not gated here, with the measured blocker", () => {
    expect(MIG).toMatch(/Dashboard\.jsx/);
    expect(MIG).toMatch(/Pipeline\.jsx/);
    expect(MIG).toMatch(/PostgREST issues `select \*`/);
    expect(MIG).toMatch(/never read\s+-- `rate_amount`|never read\n-- `rate_amount`|never read `rate_amount`/);
    expect(MIG).toMatch(/SECURITY_REVIEW_BACKLOG/);
  });

  it("mirrors the app's own route ACL rather than inventing a role list", () => {
    const pred = STMTS.slice(STMTS.indexOf("function public.can_write_billing_data"),
                             STMTS.indexOf("revoke all on function public.can_write_billing_data"));
    for (const role of ["executive_director", "office_manager", "compliance_manager", "app_manager",
                        "accounting_manager", "resident_services_coordinator", "placement_agent"]) {
      expect(pred).toContain(`'${role}'`);
    }
    // the seats that reach no billing page are absent
    for (const role of ["caregiver", "home_director", "home_admin", "it_department", "care_home_staff"]) {
      expect(pred).not.toContain(`'${role}'`);
    }
    // and the four unrestricted-nav roles in the migration are exactly ROLE_NAV_ACCESS's null entries
    const perms = fs.readFileSync(path.join(ROOT, "src/lib/permissions.js"), "utf8");
    const navBlock = perms.slice(perms.indexOf("export const ROLE_NAV_ACCESS = {"));
    const unrestricted = [...navBlock.slice(0, navBlock.indexOf("\n};")).matchAll(/^\s*(\w+):\s*null,/gm)]
      .map((m) => m[1]).sort();
    expect(unrestricted).toEqual(["app_manager", "compliance_manager", "executive_director", "office_manager"]);
    for (const r of unrestricted) expect(pred).toContain(`'${r}'`);
  });

  it("reuses the established finance predicate and requires an active login", () => {
    const pred = STMTS.slice(STMTS.indexOf("function public.can_write_billing_data"),
                             STMTS.indexOf("revoke all on function public.can_write_billing_data"));
    expect(pred).toMatch(/public\.has_finance_access\(\)/);
    expect(pred).not.toMatch(/finance_access_grant/);     // not re-implemented
    expect(pred).toMatch(/up\.is_active = true/);
    expect(pred).toMatch(/auth\.uid\(\)/);
    expect(pred).not.toMatch(/additional_roles/);          // primary functional role only, like every other gate
  });

  it("takes no caller-supplied identity and is closed to anon", () => {
    expect(STMTS).toMatch(/can_write_billing_data\(\) returns boolean/);
    expect(STMTS).toMatch(/revoke all on function public\.can_write_billing_data\(\) from public, anon/);
    const grantsToAnon = STMTS.match(/\bgrant\b[^;]*\banon\b[^;]*;/gi) ?? [];
    expect(grantsToAnon).toEqual([]);
  });

  it("writes no financial row and changes no schema", () => {
    for (const t of [...TABLES, "resident", "lead", "contractor_payment", "check_register"]) {
      expect(STMTS).not.toMatch(new RegExp(`(insert into|update|delete from)\\s+(public\\.)?${t}\\b`, "i"));
    }
    expect(STMTS).not.toMatch(/alter table[^;]*add column/i);
    expect(STMTS).not.toMatch(/drop table|truncate/i);
  });

  it("records that placement_agent is included on purpose, not by oversight", () => {
    expect(MIG).toMatch(/placement_agent/);
    expect(MIG).toMatch(/Billing tab has NO role gate/);
    expect(MIG).toMatch(/takes nothing away/);
  });

  it("notes that service_role and definer functions still write freely", () => {
    expect(MIG).toMatch(/service_role` bypasses RLS/);
    expect(MIG).toMatch(/SECURITY DEFINER function runs as its owner/);
    expect(MIG).toMatch(/no SECURITY INVOKER function/);
  });
});
