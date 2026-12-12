// Staff files lock (migration 20261212190400): drift guard + safety properties.
//  1. The roles that may use staff files include EVERY role that already holds the staff SSN gate (_can_access_ssn()), read from the
//     NEWEST migration that defines it, so a merged decision (#1454/#1455/#1457) can never be locked out of staff files by a later edit.
//  2. The roles the owner left out stay out.
//  3. The migration adds restrictive policies only, drops nothing, and never redefines the overseer lock functions.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const dir = path.join(ROOT, "supabase/migrations");
const strip = (s) => s.replace(/--[^\n]*/g, "");
const read = (f) => fs.readFileSync(path.join(dir, f), "utf8");

const lockFile = fs.readdirSync(dir).find((f) => f.endsWith("_staff_files_lock.sql"));
const lockSql = strip(read(lockFile));

const ssnFile = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith(".sql"))
  .filter((f) => /create or replace function public\._can_access_ssn\(\)/i.test(strip(read(f))))
  .sort()
  .pop();
const ssnSql = strip(read(ssnFile));

function lockRoles() {
  const fn = lockSql.match(/function public\.staff_files_role_allowed[\s\S]*?\$\$;/)[0];
  const list = fn.match(/array\[([\s\S]*?)\]::text\[\]/)[1];
  return [...list.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
}
function ssnRoles() {
  const fn = ssnSql.match(/function public\._can_access_ssn\(\)[\s\S]*?\$function\$;/)[0];
  const list = fn.match(/normalize_role\(fa\.assigned_role\) in\s*\(([\s\S]*?)\)\)/)[1];
  return [...list.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
}

describe("staff files lock", () => {
  it("is stamped in the 20261212190400+ lane", () => {
    expect(lockFile.slice(0, 14) >= "20261212190400").toBe(true);
  });

  it("every role that holds the staff SSN gate may also use staff files", () => {
    const allowed = new Set(lockRoles());
    for (const r of ssnRoles()) expect(allowed.has(r), `${r} would lose staff files`).toBe(true);
  });

  it("keeps the Team Lead and Home Director (merged decisions) and the document seats", () => {
    const allowed = new Set(lockRoles());
    for (const r of ["compliance_manager", "home_director", "app_manager", "executive_director", "office_manager", "accounting_manager", "resident_services_coordinator"]) {
      expect(allowed.has(r), r).toBe(true);
    }
  });

  it("does not let the roles with no staff-file screen in", () => {
    const allowed = new Set(lockRoles());
    for (const r of ["placement_agent", "caregiver", "home_admin", "home_overseer", "care_home_staff", "care_home_admin"]) {
      expect(allowed.has(r), r).toBe(false);
    }
  });

  it("keeps the Workforce tab grants and a platform admin", () => {
    expect(lockSql).toMatch(/'Workforce',\s*'Workforce:staff-directory'/);
    expect(lockSql).toMatch(/p_platform_role = 'admin'/);
  });

  it("only adds restrictive policies and drops nothing but its own policy names", () => {
    expect(lockSql).toMatch(/create policy care_home_file_staff_lock on public\.care_home_file\s+as restrictive/);
    expect(lockSql).toMatch(/create policy care_home_files_staff_folder_lock on storage\.objects\s+as restrictive/);
    expect(lockSql).not.toMatch(/drop\s+(table|column|function|schema|type)/i);
    expect(lockSql).not.toMatch(/\bdelete\s+from\b|\btruncate\b/i);
    const drops = [...lockSql.matchAll(/drop policy if exists (\w+)/gi)].map((m) => m[1]);
    expect(drops.sort()).toEqual(["care_home_file_staff_lock", "care_home_files_staff_folder_lock"]);
  });

  it("never redefines or alters the overseer lock functions, and never touches the bucket", () => {
    expect(lockSql).not.toMatch(/overseer_can_(read|add|change)_object|overseer_lock_applies|overseer_files_lock/);
    expect(lockSql).not.toMatch(/storage\.buckets/);
    expect(lockSql).not.toMatch(/create policy authenticated_all|drop policy[^;]*authenticated_all/);
  });

  it("revokes PUBLIC and anon on every function it creates", () => {
    for (const fn of ["staff_files_role_allowed", "can_use_staff_files", "is_staff_file_object"]) {
      expect(lockSql, fn).toMatch(new RegExp(`revoke all on function public\\.${fn}\\([^)]*\\) from public, anon`));
    }
  });

  it("has a rollback file that drops what the migration made", () => {
    const rb = fs.readFileSync(path.join(ROOT, "supabase/rollbacks/20261212190400_rollback_staff_files_lock.sql"), "utf8");
    expect(rb).toMatch(/drop policy if exists care_home_file_staff_lock/);
    expect(rb).toMatch(/drop policy if exists care_home_files_staff_folder_lock/);
    expect(rb).toMatch(/drop function if exists public\.can_use_staff_files/);
  });
});
