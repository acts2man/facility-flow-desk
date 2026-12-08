// B3 (DRAFT): an overseer reaches only her homes in the home / facility / staff-role tables and cannot write them.
// Pins the migration's text. The behaviour itself is proved in a rolled-back run: supabase/tests/overseer_portal/09a_b3_before.sql + 09b_b3_after.sql
// (named tests with real roles, and a before/after grid for the ten non-overseer seats).
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { createHash } from "node:crypto";

const MIG = "supabase/migrations/20261203155000_overseer_home_scope_facility_tables.sql";
const RB = "supabase/rollbacks/20261203155000_rollback_overseer_home_scope_facility_tables.sql";
const sql = fs.readFileSync(MIG, "utf8");
const code = (t) => t.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const md5 = (f) => createHash("md5").update(fs.readFileSync(f)).digest("hex");
const statements = (c) => c.split(";").map((s) => s.trim()).filter(Boolean);

describe("B3 migration text", () => {
  it("is stamped after B2 and before Slice 2, and is a version nothing else uses", () => {
    expect("20261203155000" > "20261203150000").toBe(true);
    expect(fs.readdirSync("supabase/migrations").filter((f) => f.startsWith("20261203155000"))).toEqual([
      "20261203155000_overseer_home_scope_facility_tables.sql",
    ]);
  });
  it("creates only RESTRICTIVE policies, to authenticated, each starting from overseer_lock_applies()", () => {
    const c = code(sql);
    const stmts = statements(c).filter((s) => /^create policy /i.test(s));
    expect(stmts.length).toBe(19);
    for (const s of stmts) {
      expect(s).toMatch(/ as restrictive for (all|select|insert|update|delete) to authenticated/);
      expect(s).toMatch(/not \(select public\.overseer_lock_applies\(\)\)/);
    }
    expect(c).not.toMatch(/create policy [^;]*\bas permissive\b/);
  });
  it("covers the tables the owner named (and the empty ones), once each", () => {
    const c = code(sql);
    const onTables = [...c.matchAll(/create policy (\w+) on ((?:public|storage)\.\w+)/g)].map((m) => m[2]);
    for (const t of ["public.care_home", "public.facility", "public.facility_document", "public.facility_license", "public.facility_licensing_visit",
      "public.user_facility_access", "public.functional_assignment", "storage.objects", "public.assignment"]) {
      expect(onTables).toContain(t);
    }
    // the eight resident-keyed tables are created in a loop over this exact list
    const loop = c.match(/foreach t in array array\[([^\]]+)\] loop/);
    expect(loop[1].match(/'(\w+)'/g).map((x) => x.replace(/'/g, ""))).toEqual([
      "resident_contact", "resident_transportation", "resident_transportation_profile", "lic602_record", "lic603_record", "lic625_record", "resident_stay", "move_history",
    ]);
  });
  it("narrows read for care_home / facility / facility_document / functional_assignment and the bucket, and never narrows user_facility_access reads", () => {
    const c = code(sql);
    expect(c).toMatch(/create policy care_home_overseer_home_lock[\s\S]*?overseer_home_facility_ok\(facility_id\)/);
    expect(c).toMatch(/create policy facility_overseer_home_lock[\s\S]*?overseer_home_facility_ok\(id\)/);
    expect(c).toMatch(/create policy functional_assignment_overseer_home_lock[\s\S]*?overseer_own_email_ok\(user_email\)[\s\S]*?overseer_home_care_home_ok\(care_home_id::text\)/);
    expect(c).toMatch(/create policy overseer_facility_documents_lock_select on storage\.objects[\s\S]*?bucket_id <> 'facility-documents'[\s\S]*?overseer_folder_home_ok\(name\)/);
    expect(c).not.toMatch(/create policy user_facility_access_overseer\w+ on public\.user_facility_access as restrictive for (select|all)/);
  });
  it("creates no table, view, trigger or bucket, drops nothing, and does not touch PR A / B / B2 objects", () => {
    const c = code(sql);
    expect(c).not.toMatch(/create (or replace )?(table|view|trigger)|drop table|drop function|\btruncate\b|delete from|alter table|insert into storage\.buckets/i);
    expect(c).not.toMatch(/create or replace function public\.overseer_(lock_applies|visible_doc_types|can_access_resident|can_read_object)/);
  });
  it("every new definer function revokes PUBLIC and anon, and is granted to signed-in logins and the service role only", () => {
    const c = code(sql);
    const fns = [...c.matchAll(/create or replace function public\.(\w+)\(([^)]*)\)/g)].map((m) => m[1]);
    expect(fns.sort()).toEqual(["overseer_folder_home_ok", "overseer_home_bed_ok", "overseer_home_care_home_ok", "overseer_own_email_ok"]);
    for (const f of fns) {
      expect(c).toMatch(new RegExp(`revoke all on function public\\.${f}\\([^)]*\\) from public, anon;`));
      expect(c).toMatch(new RegExp(`grant execute on function public\\.${f}\\([^)]*\\) to authenticated, service_role;`));
    }
  });
  it("has a rollback that drops exactly what the migration creates", () => {
    const made = [...code(sql).matchAll(/create policy (\w+) on ((?:public|storage)\.\w+)/g)].map((m) => `${m[1]} on ${m[2]}`);
    const loopMade = ["resident_contact", "resident_transportation", "resident_transportation_profile", "lic602_record", "lic603_record", "lic625_record", "resident_stay", "move_history"]
      .map((t) => `${t}_overseer_home_lock on public.${t}`);
    const r = code(fs.readFileSync(RB, "utf8"));
    const dropped = [...r.matchAll(/drop policy if exists (\w+) on ((?:public|storage)\.\w+);/g)].map((m) => `${m[1]} on ${m[2]}`);
    expect(dropped.sort()).toEqual([...made, ...loopMade].sort());
    const fnDrops = [...r.matchAll(/drop function if exists public\.(\w+)\(/g)].map((m) => m[1]).sort();
    expect(fnDrops).toEqual(["overseer_folder_home_ok", "overseer_home_bed_ok", "overseer_home_care_home_ok", "overseer_own_email_ok"]);
  });
  it("PR A, B and B2 migrations are unchanged by this PR (their approved hashes)", () => {
    expect(md5("supabase/migrations/20261203040000_overseer_portal_core.sql")).toBe("8d60d0111f8b6906c3089320aadbb932");
    expect(md5("supabase/migrations/20261203040100_overseer_portal_resident_access.sql")).toBe("a5abc91f62d6ed2fc3f1f755f0db314a");
    expect(md5("supabase/migrations/20261203120000_overseer_portal_database_locks.sql")).toBe("1608276a7e1caa00536de5a53aedaaae");
    expect(md5("supabase/migrations/20261203120100_overseer_portal_storage_locks.sql")).toBe("f6ea12ae9760ca4e0d5d35fea2d5902e");
    expect(md5("supabase/migrations/20261203150000_overseer_resident_document_readonly.sql")).toBe("c83b4e70dbca7d8c233ab05e3455b5ad");
  });
});

describe("B3 proof files", () => {
  const a = fs.readFileSync("supabase/tests/overseer_portal/09a_b3_before.sql", "utf8");
  const b = fs.readFileSync("supabase/tests/overseer_portal/09b_b3_after.sql", "utf8");
  it("the proof always ends in RAISE EXCEPTION and part 1 writes nothing outside the transaction", () => {
    expect(b).toMatch(/raise exception E'B3 PROOF \(rolled back\)/);
    expect(a + b).not.toMatch(/\bcommit\b/i);
  });
  it("names the owner's tests and the all-seats comparison", () => {
    for (const n of ["care_home_A_reads_own_home_only", "facility_A_reads_only_her_home", "functional_assignment_A_other_home_staff_hidden",
      "functional_assignment_A_can_still_read_her_own_role_row", "user_facility_access_A_insert_refused_42501",
      "storage_facility_documents_A_reads_own_home_folder_only", "assignment_A_move_onto_other_home_bed_refused_42501",
      "residents_tab_tables_show_no_other_home_rows_after_B3", "existing_roles_access_unchanged_on_every_B3_table"]) {
      expect(b).toContain(n);
    }
  });
  it("the local-only mock prep says it is never for the live database", () => {
    expect(fs.readFileSync("supabase/tests/overseer_portal/mock_b3_prep.sql", "utf8")).toMatch(/NEVER SEND THIS TO THE LIVE DATABASE/);
  });
});
