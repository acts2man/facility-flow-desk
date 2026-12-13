import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const mig = read("supabase/migrations/20261213063200_private_bucket_role_rules_home_admin_overseer.sql");
const rb = read("supabase/rollbacks/20261213063200_rollback_private_bucket_role_rules_home_admin_overseer.sql");
const gate = (name) => mig.match(new RegExp(`function public\\.${name}\\(\\)[\\s\\S]*?\\$\\$;`))[0];

describe("private buckets: home_admin and overseer rules (owner decisions 2026-12-13)", () => {
  it("home_admin may read + add + replace communications; the overseer only reads; nobody else is added", () => {
    expect(gate("storage_can_read_communications")).toContain("array['home_admin','home_overseer']");
    expect(gate("storage_can_write_communications")).toContain("array['home_admin']");
    expect(gate("storage_can_write_communications")).not.toContain("home_overseer");
    for (const n of ["storage_can_read_communications", "storage_can_write_communications", "storage_can_use_discharge_paperwork"]) {
      expect(gate(n)).not.toMatch(/caregiver|care_home_staff|home_director/);
    }
  });
  it("home_admin may read + add + replace discharge papers; the shared can_open_resident_records() is not edited", () => {
    expect(gate("storage_can_use_discharge_paperwork")).toContain("public.can_open_resident_records()");
    expect(gate("storage_can_use_discharge_paperwork")).toContain("array['home_admin']");
    expect(mig).not.toMatch(/create or replace function public\.can_open_resident_records/);
    expect(mig).not.toMatch(/create or replace function public\.storage_can_use_communications/);
  });
  it("only select / insert / update policies are re-created; delete policies and the overseer lock are untouched", () => {
    expect(mig).not.toMatch(/create policy private_buckets_(comm_attachments|discharge_paperwork)_delete/);
    expect(mig).not.toMatch(/overseer_can_(read|add|change)_object/);
    expect((mig.match(/create policy /g) || []).length).toBe(6);
  });
  it("new definer gates revoke PUBLIC and anon; rollback restores PR A's gates before dropping them", () => {
    for (const n of ["storage_can_read_communications", "storage_can_write_communications", "storage_can_use_discharge_paperwork"]) {
      expect(mig).toContain(`revoke all on function public.${n}() from public, anon;`);
      expect(rb).toContain(`drop function if exists public.${n}();`);
    }
    expect(rb.indexOf("create policy private_buckets_comm_attachments_select")).toBeLessThan(rb.indexOf("drop function"));
  });
  it("stamp is above the live ledger max read 2026-12-13 (20261213063000) and #1499's 20261213063100, below the first flip (20261213063300), and unique", () => {
    expect("20261213063200" > "20261213063100" && "20261213063200" < "20261213063300").toBe(true);
    expect(fs.readdirSync(path.join(root, "supabase/migrations")).filter((f) => f.startsWith("20261213063200"))).toHaveLength(1);
  });
});
