// SSN gate drift guard — who may reveal / edit SSNs, set the one 6-digit PIN,
// and (via can_open_pin_locked_doc) open the SSN-bearing documents.
//   Team Lead    (compliance_manager) — owner decision 2026-12-10
//   Home Director (home_director)     — owner decision 2026-12-11, "she is the
//     Team Leads' boss, so she gets at least what they get"
//
// Pins three things:
//  1. the JS gate canAccessSSN and the SQL gate public._can_access_ssn() name the
//     same roles (drift guard — they are inline twins);
//  2. the roles the owner said stay blocked really are blocked on both sides;
//  3. the migration changes ONLY that allow-list — it does not touch
//     _can_access_sensitive_docs, drops nothing, and reloads the PostgREST schema.
//
// The SQL side is read from the NEWEST committed migration that redefines
// _can_access_ssn(), not from a fixed filename, so adding a role stays "edit the
// JS list, ship one migration" and this guard keeps watching the live shape.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { canAccessSSN, ROLE_NAV_ACCESS } from "@/lib/permissions";

const ROOT = path.resolve(__dirname, "../../..");
const dir = path.join(ROOT, "supabase/migrations");
const DEFINES_GATE = /create or replace function public\._can_access_ssn\(\)/i;
const file = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith(".sql"))
  .filter((f) => DEFINES_GATE.test(fs.readFileSync(path.join(dir, f), "utf8").replace(/--[^\n]*/g, "")))
  .sort()
  .pop();
const raw = fs.readFileSync(path.join(dir, file), "utf8");
// Comments stripped, so prose in the header can neither satisfy nor break a pattern.
const sql = raw.replace(/--[^\n]*/g, "");

// home_director is deliberately NOT here any more (owner decision 2026-12-11).
// home_admin is the Administrator-Overseer-adjacent seat and is a different role.
const BLOCKED = ["placement_agent", "home_overseer", "home_admin", "caregiver"];

function sqlGateRoles() {
  const fn = sql.match(/function public\._can_access_ssn\(\)[\s\S]*?\$function\$;/)[0];
  const list = fn.match(/normalize_role\(fa\.assigned_role\) in\s*\(([\s\S]*?)\)\)/)[1];
  return [...list.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
}

describe("SSN access: JS canAccessSSN vs SQL _can_access_ssn()", () => {
  it("the migration exists and is stamped later than the live ledger max when written", () => {
    expect(file).toBeTruthy();
    // Live ledger max read 2026-12-11 before the home_director migration was written.
    expect(file.slice(0, 14) > "20261211130500").toBe(true);
  });

  it("the SQL allow-list equals exactly the roles the JS gate lets in", () => {
    const probe = new Set([
      ...Object.keys(ROLE_NAV_ACCESS),
      "home_overseer", "caregiver", "placement_agent", "accounting_manager",
      "care_home_staff", "care_home_admin", "care_home_director",
      "compliance_manager", "home_director", "it_department",
      "executive", "director", "staff", "admin",
    ]);
    const jsAllowed = [...probe].filter((r) => canAccessSSN(r, "user")).sort();
    expect(jsAllowed).toContain("compliance_manager");
    expect(jsAllowed).toContain("home_director");
    expect(sqlGateRoles()).toEqual(jsAllowed);
  });

  it("home_director is allowed, and is the only role this migration adds", () => {
    expect(canAccessSSN("home_director", "user")).toBe(true);
    expect(sqlGateRoles()).toEqual([
      "accounting_manager", "app_manager", "compliance_manager", "executive_director",
      "home_director", "it_department", "office_manager", "resident_services_coordinator",
    ]);
  });

  it("the Team Lead grant of 2026-12-10 is still in place", () => {
    expect(canAccessSSN("compliance_manager", "user")).toBe(true);
    expect(sqlGateRoles()).toContain("compliance_manager");
  });

  it("a Home Director gets the SSN gate, never the document allow-list", () => {
    // The bank / card documents (resident ach_cc_form, staff ach) hang off
    // _can_access_sensitive_docs(), which this migration must never touch — that
    // is the one thing keeping them locked for her and for a Team Lead.
    expect(sql).not.toMatch(/_can_access_sensitive_docs/);
  });

  it("placement_agent, home_overseer, home_admin, caregiver stay blocked", () => {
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
