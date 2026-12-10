// Team Lead (compliance_manager) SSN access — owner decision 2026-12-10.
//
// Pins three things:
//  1. the JS gate canAccessSSN and the SQL gate public._can_access_ssn() name the
//     same roles (drift guard — they are inline twins);
//  2. the roles the owner said stay blocked really are blocked on both sides;
//  3. the migration changes ONLY that allow-list — it does not touch
//     _can_access_sensitive_docs, drops nothing, and reloads the PostgREST schema.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { canAccessSSN, ROLE_NAV_ACCESS } from "@/lib/permissions";

const ROOT = path.resolve(__dirname, "../../..");
const dir = path.join(ROOT, "supabase/migrations");
const file = fs
  .readdirSync(dir)
  .find((f) => f.endsWith("_can_access_ssn_add_compliance_manager.sql"));
const raw = fs.readFileSync(path.join(dir, file), "utf8");
// Comments stripped, so prose in the header can neither satisfy nor break a pattern.
const sql = raw.replace(/--[^\n]*/g, "");

const BLOCKED = ["placement_agent", "home_overseer", "home_admin", "home_director", "caregiver"];

function sqlGateRoles() {
  const fn = sql.match(/function public\._can_access_ssn\(\)[\s\S]*?\$function\$;/)[0];
  const list = fn.match(/normalize_role\(fa\.assigned_role\) in\s*\(([\s\S]*?)\)\)/)[1];
  return [...list.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
}

describe("SSN access: JS canAccessSSN vs SQL _can_access_ssn()", () => {
  it("the migration exists and is stamped later than the live ledger max when written", () => {
    expect(file).toBeTruthy();
    expect(file.slice(0, 14) > "20261209044500").toBe(true);
  });

  it("the SQL allow-list equals exactly the roles the JS gate lets in", () => {
    const probe = new Set([
      ...Object.keys(ROLE_NAV_ACCESS),
      "home_overseer", "caregiver", "placement_agent", "accounting_manager",
      "care_home_staff", "care_home_admin", "care_home_director",
      "compliance_manager", "it_department", "executive", "director", "staff", "admin",
    ]);
    const jsAllowed = [...probe].filter((r) => canAccessSSN(r, "user")).sort();
    expect(jsAllowed).toContain("compliance_manager");
    expect(sqlGateRoles()).toEqual(jsAllowed);
  });

  it("compliance_manager is allowed and is the only role added", () => {
    expect(canAccessSSN("compliance_manager", "user")).toBe(true);
    expect(sqlGateRoles()).toEqual([
      "accounting_manager", "app_manager", "compliance_manager", "executive_director",
      "it_department", "office_manager", "resident_services_coordinator",
    ]);
  });

  it("placement_agent, home_overseer, home_admin, home_director, caregiver stay blocked", () => {
    for (const r of BLOCKED) {
      expect(canAccessSSN(r, "user")).toBe(false);
      expect(sqlGateRoles()).not.toContain(r);
    }
  });

  it("platform admin stays a fallback only for a login with no functional role", () => {
    expect(canAccessSSN(null, "admin")).toBe(true);
    expect(canAccessSSN("caregiver", "admin")).toBe(false);
    expect(sql).toMatch(/up\.role = 'admin'/);
  });

  it("an additional role never widens the SQL gate (primary role only)", () => {
    expect(sql).not.toMatch(/additional_roles|_has_functional_role/);
  });

  it("the migration touches only _can_access_ssn and reloads the schema", () => {
    expect(sql).not.toMatch(/_can_access_sensitive_docs/);
    expect(sql).not.toMatch(/\bdrop\b/i);
    expect(sql).not.toMatch(/\brevoke\b|\bgrant\b/i);
    // one function replaced, nothing else created
    expect((sql.match(/create or replace function/gi) || []).length).toBe(1);
    expect(sql).not.toMatch(/create (table|policy|trigger|view|index)/i);
    expect(sql.trimEnd()).toMatch(/notify pgrst, 'reload schema';$/);
  });

  it("it keeps the function SECURITY INVOKER with no search_path, as live has it", () => {
    const fn = sql.match(/function public\._can_access_ssn\(\)[\s\S]*?\$function\$;/)[0];
    expect(fn).not.toMatch(/security definer/i);
    expect(fn).not.toMatch(/set search_path/i);
    expect(fn).toMatch(/language sql/i);
  });
});
