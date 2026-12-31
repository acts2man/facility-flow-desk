// Level 10 Admin Overseer Playbook made to match the CRM (owner decision 2026-12-24). Pins the migration's shape and the
// shutoff helpers: the new walkthrough checks, the monthly safety check keeping its key and type, the shutoff table and
// private bucket going only through maintenance_review_scope_ok(), and no names in the Team Hub text.
import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";

vi.mock("@/lib/supabaseClient", () => ({ supabase: {} }));
import { SHUTOFF_KINDS, shutoffsByKind, shutoffPhotoPath, SHUTOFF_BUCKET } from "@/lib/homeShutoffApi";

const SQL = fs.readFileSync("supabase/migrations/20261226214700_level10_playbook_safety_checks.sql", "utf8");

describe("level 10 playbook migration", () => {
  it("adds the eight new walkthrough checks with on conflict do nothing", () => {
    for (const code of ["EF10", "EF11", "RX11", "CP04", "HW09", "HW10", "HW11", "BA07"]) expect(SQL).toContain(`('${code}',`);
    expect(SQL).toMatch(/insert into public\.walkthrough_item[\s\S]*?on conflict \(code\) do nothing;/);
  });
  it("keeps the monthly task's type, key and first-business-day rule", () => {
    expect(SQL).toContain("md5('overseer_filter_change:' || v_month || ':' || h.facility_id::text)::uuid");
    expect(SQL).toContain("'monthly_first_work_day'");
    expect(SQL).toContain("'Monthly safety check - Home #'");
    expect(SQL).toMatch(/revoke all on function public\.generate_overseer_filter_tasks\(boolean, date\) from public, anon, authenticated;/);
  });
  it("locks the shutoff table and bucket", () => {
    expect(SQL).toContain("alter table public.home_shutoff enable row level security;");
    expect(SQL).toMatch(/revoke all on table public\.home_shutoff from authenticated;/);
    expect(SQL).toMatch(/values \('home-shutoff-photos', 'home-shutoff-photos', false,/);
    expect(SQL).toMatch(/set public = false/);
    expect((SQL.match(/maintenance_review_scope_ok\(/g) || []).length).toBeGreaterThanOrEqual(3);
    for (const f of ["home_shutoff_photo_ok(text)", "home_shutoff_read(uuid)", "home_shutoff_save(uuid, text, text, text)"]) {
      expect(SQL).toContain(`revoke all on function public.${f} from public, anon;`);
    }
  });
  it("touches no billing or payroll table", () => {
    for (const t of ["accounting_invoice", "accounting_payment", "billing_profile", "contractor_payment", "timecard"]) expect(SQL).not.toContain(t);
  });
  it("names nobody in the Team Hub text", () => {
    for (const n of ["Troy", "Pio", "Javier", "Mark Labella", "Nina"]) expect(SQL).not.toContain(n);
  });
});

describe("shutoff helpers", () => {
  it("lists the four shutoffs and fills missing ones", () => {
    expect(SHUTOFF_KINDS.map((k) => k.kind)).toEqual(["water_main", "irrigation", "electrical_main", "gas"]);
    const v = shutoffsByKind([{ kind: "gas", location: "Side yard", photo_path: "a/b.jpg" }]);
    expect(v.gas).toEqual({ location: "Side yard", photo_path: "a/b.jpg" });
    expect(v.water_main).toEqual({ location: "", photo_path: "" });
    expect(shutoffsByKind({ ok: true }).irrigation).toEqual({ location: "", photo_path: "" });
  });
  it("uploads to the path the bucket policy accepts", () => {
    const fac = "11111111-1111-1111-1111-111111111111"; const id = "22222222-2222-2222-2222-222222222222";
    const p = shutoffPhotoPath(fac, id);
    const re = /'\^\[0-9a-f\]\{8\}-[^']+'/.exec(SQL)[0].slice(1, -1);
    expect(new RegExp(re).test(p)).toBe(true);
    expect(SHUTOFF_BUCKET).toBe("home-shutoff-photos");
  });
  it("the shutoff kinds match the table CHECK", () => {
    for (const { kind } of SHUTOFF_KINDS) expect(SQL).toContain(`'${kind}'`);
  });
});
