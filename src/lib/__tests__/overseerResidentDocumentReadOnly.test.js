// B2 (owner decision 2026-12-02): an overseer reads resident documents of the visible types and cannot add, change or delete one.
// Pins the migration's text and the screen switch. The behaviour itself is proved in a rolled-back run:
// supabase/tests/overseer_portal/08a_b2_before.sql + 08b_b2_after.sql (named tests, real roles).
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { OVERSEER_DOCUMENT_UPLOAD_ENABLED } from "@/lib/overseerDocumentPhase";

const MIG = "supabase/migrations/20261203150000_overseer_resident_document_readonly.sql";
const RB = "supabase/rollbacks/20261203150000_rollback_overseer_resident_document_readonly.sql";
const sql = fs.readFileSync(MIG, "utf8");
const code = (t) => t.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

describe("B2 migration text", () => {
  it("is stamped after PR B's last migration and is a version nothing else uses", () => {
    expect("20261203150000" > "20261203120100").toBe(true);
    const dups = fs.readdirSync("supabase/migrations").filter((f) => f.startsWith("20261203150000"));
    expect(dups).toEqual(["20261203150000_overseer_resident_document_readonly.sql"]);
  });
  it("creates exactly four RESTRICTIVE policies, all on resident_document, one per command", () => {
    const c = code(sql);
    const made = [...c.matchAll(/create policy (\w+) on public\.(\w+) as restrictive for (select|insert|update|delete) to authenticated/g)];
    expect(made.map((m) => [m[1], m[2], m[3]])).toEqual([
      ["resident_document_overseer_visible_types", "resident_document", "select"],
      ["resident_document_overseer_no_insert", "resident_document", "insert"],
      ["resident_document_overseer_no_update", "resident_document", "update"],
      ["resident_document_overseer_no_delete", "resident_document", "delete"],
    ]);
    expect(c).not.toMatch(/create policy [^;]*\bas permissive\b/);
  });
  it("is TRUE for every login that is not an overseer (each condition starts from overseer_lock_applies())", () => {
    const c = code(sql);
    expect((c.match(/not \(select public\.overseer_lock_applies\(\)\)/g) || []).length).toBe(4);
    expect(c).toMatch(/document_type = any \(public\.overseer_visible_doc_types\(\)\)/);
  });
  it("does not touch the PIN-locked document guard, any other table, storage, or a function", () => {
    const c = code(sql);
    expect(c).not.toMatch(/guard_pin_locked|_guard_pin_locked|ach_cc_form/);
    expect(c).not.toMatch(/storage\./);
    expect(c).not.toMatch(/create (or replace )?function|alter table|drop table|drop function|\btruncate\b|delete from/i);
    const tables = [...c.matchAll(/on public\.(\w+)/g)].map((m) => m[1]);
    expect(new Set(tables)).toEqual(new Set(["resident_document"]));
  });
  it("has a rollback that drops exactly those four policies and nothing else", () => {
    const r = code(fs.readFileSync(RB, "utf8"));
    const dropped = [...r.matchAll(/drop policy if exists (\w+) on public\.resident_document;/g)].map((m) => m[1]);
    expect(dropped.sort()).toEqual(["resident_document_overseer_no_delete", "resident_document_overseer_no_insert", "resident_document_overseer_no_update", "resident_document_overseer_visible_types"]);
    expect(r.replace(/drop policy if exists \w+ on public\.resident_document;/g, "").trim()).toBe("");
  });
  it("PR B's own four migrations are unchanged by this PR (their approved hashes)", async () => {
    const { createHash } = await import("node:crypto");
    const md5 = (f) => createHash("md5").update(fs.readFileSync(f)).digest("hex");
    expect(md5("supabase/migrations/20261203120000_overseer_portal_database_locks.sql")).toBe("1608276a7e1caa00536de5a53aedaaae");
    expect(md5("supabase/migrations/20261203120100_overseer_portal_storage_locks.sql")).toBe("f6ea12ae9760ca4e0d5d35fea2d5902e");
    expect(md5("supabase/migrations/20261203040000_overseer_portal_core.sql")).toBe("8d60d0111f8b6906c3089320aadbb932");
    expect(md5("supabase/migrations/20261203040100_overseer_portal_resident_access.sql")).toBe("a5abc91f62d6ed2fc3f1f755f0db314a");
  });
});

describe("B2 named proof tests exist", () => {
  const p = fs.readFileSync("supabase/tests/overseer_portal/08b_b2_after.sql", "utf8");
  it("includes the retag attack as a named test that must end in 42501", () => {
    expect(p).toMatch(/overseer_retag_attack_visible_row_refused_42501/);
    expect(p).toMatch(/overseer_retag_attack_hidden_row_changes_nothing/);
    expect(p).toMatch(/overseer_retag_into_pin_locked_refused_42501/);
    expect(p).toMatch(/existing_roles_resident_document_access_unchanged/);
  });
});

describe("B2 screen switch", () => {
  it("overseer document upload is off, and the tab only offers it through the switch", () => {
    expect(OVERSEER_DOCUMENT_UPLOAD_ENABLED).toBe(false);
    const tab = fs.readFileSync("src/components/overseer/resident/OverseerDocumentsTab.jsx", "utf8");
    expect(tab).toMatch(/onUpload=\{OVERSEER_DOCUMENT_UPLOAD_ENABLED \? \(\) => setOpen\(true\) : undefined\}/);
  });
});
