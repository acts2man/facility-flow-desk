import { describe, it, expect } from "vitest";
import fs from "node:fs";

const file = "supabase/migrations/20261227050000_lead_read_write_roles.sql";
const sql = fs.readFileSync(file, "utf8").replace(/--.*$/gm, "");
const roles = (fn) => {
  const body = sql.slice(sql.indexOf(`function public.${fn}()`));
  const first = body.match(/any \(array\[([^\]]+)\]\)/)[1];
  return first.split(",").map((s) => s.trim().replace(/'/g, "")).sort();
};

describe("lead read / write roles (Q40)", () => {
  it("read: placement, RSC, executives, operations manager, Team Leads, Home Directors, accounting", () => {
    expect(roles("can_read_leads")).toEqual(
      ["accounting_manager", "app_manager", "compliance_manager", "executive_director", "home_director", "office_manager", "placement_agent", "resident_services_coordinator"].sort(),
    );
  });
  it("write: placement, RSC, executives, operations manager only (Team Leads, Home Directors, accounting read only)", () => {
    expect(roles("can_write_leads")).toEqual(
      ["app_manager", "executive_director", "office_manager", "placement_agent", "resident_services_coordinator"].sort(),
    );
    expect(roles("can_write_leads")).not.toContain("compliance_manager");
    expect(roles("can_write_leads")).not.toContain("home_director");
    expect(roles("can_write_leads")).not.toContain("accounting_manager");
  });
  it("backup roles (additional_roles) count in both gates", () => {
    expect((sql.match(/additional_roles/g) || []).length).toBeGreaterThanOrEqual(3);
  });
  it("keeps the Document Generators picker read (packet generators) and nothing wider", () => {
    expect(sql).toMatch(/or public\.can_generate_lead_packet\(\)/);
  });
  it("one policy per command, no open policy left, anon and PUBLIC revoked on both gates", () => {
    expect(sql).toMatch(/drop policy if exists authenticated_all on public\.lead/);
    for (const [name, cmd] of [["lead_select_readers", "select"], ["lead_insert_writers", "insert"], ["lead_update_writers", "update"], ["lead_delete_writers", "delete"]]) {
      expect(sql).toMatch(new RegExp(`create policy ${name} on public\\.lead for ${cmd} to authenticated`));
    }
    expect(sql).not.toMatch(/using \(true\)|with check \(true\)/);
    for (const f of ["can_read_leads", "can_write_leads", "can_manage_support_tickets"]) {
      expect(sql).toMatch(new RegExp(`revoke all on function public\\.${f}\\(\\) from public, anon`));
    }
  });
  it("support-ticket staff arm counts backup roles but keeps the same four roles", () => {
    const block = sql.slice(sql.indexOf("function public.can_manage_support_tickets"));
    expect((block.match(/'executive_director','app_manager','office_manager','it_department'/g) || []).length).toBe(2);
  });
});
