// Pins 20261127170500_fix_bulk_delete_threads_permanent_text_uuid.sql. communication_message.thread_id is TEXT while the
// function's p_ids is uuid[]; `thread_id = any(p_ids)` raised "operator does not exist: text = uuid" on every call.
// Behaviour was proven in a rolled-back transaction (supabase/tests/fix_bulk_delete_threads_permanent/01_rollback_dry_run.sql).
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const read = (p) => fs.readFileSync(path.join(process.cwd(), p), "utf8");
const VER = "20261127170500";
const migration = read(`supabase/migrations/${VER}_fix_bulk_delete_threads_permanent_text_uuid.sql`);
const rollback = read(`supabase/rollbacks/${VER}_rollback_fix_bulk_delete_threads_permanent_text_uuid.sql`);
const dryRun = read("supabase/tests/fix_bulk_delete_threads_permanent/01_rollback_dry_run.sql");
const code = (s) => s.replace(/--[^\n]*/g, "");
const fnBody = (s) => code(s).match(/CREATE OR REPLACE FUNCTION[\s\S]*?end; \$function\$/i)?.[0].replace(/\s+/g, " ");

describe("bulk_delete_threads_permanent text = uuid fix", () => {
  it("casts the uuid array to text for the text thread_id column, and only there", () => {
    const c = code(migration);
    expect(c).toMatch(/delete from communication_message where thread_id = any\(p_ids::text\[\]\);/);
    expect(c).toMatch(/delete from communication_thread where id = any\(p_ids\);/);
    expect(c).not.toMatch(/thread_id = any\(p_ids\)/);
  });
  it("refuses anyone but the Executive Director / App Manager seats BEFORE any delete, using is_legal_exec()", () => {
    const c = code(migration);
    const gate = c.indexOf("if not public.is_legal_exec() then");
    expect(gate).toBeGreaterThan(-1);
    expect(c).toMatch(/using errcode = '42501';/);
    expect(gate).toBeLessThan(c.indexOf("delete from communication_message"));
    expect(c).not.toMatch(/\bis_exec\(\)/); // is_exec() is platform admin, a different set
  });
  it("keeps signature, SECURITY DEFINER and search_path; revokes PUBLIC/anon, keeps authenticated + service_role", () => {
    const c = code(migration);
    expect(c).toMatch(/bulk_delete_threads_permanent\(p_ids uuid\[\]\)\s+RETURNS integer/);
    expect(c).toMatch(/SECURITY DEFINER\s+SET search_path TO 'public'/);
    expect(c).toMatch(/revoke all on function public\.bulk_delete_threads_permanent\(uuid\[\]\) from public, anon;/);
    expect(c).toMatch(/grant execute on function public\.bulk_delete_threads_permanent\(uuid\[\]\) to authenticated, service_role;/);
  });
  it("rollback restores only the old comparison", () => {
    expect(code(rollback)).toMatch(/where thread_id = any\(p_ids\);/);
  });
  it("the rolled-back dry run embeds the exact function text of the migration", () => {
    expect(fnBody(dryRun)).toBe(fnBody(migration));
    expect(dryRun).toMatch(/raise exception 'RESULT/);
    for (const needle of ["finance seat", "normal staff login", "signed out (anon)", "allowed seat (Executive Director / App Manager)"]) expect(dryRun).toContain(needle);
  });
});
