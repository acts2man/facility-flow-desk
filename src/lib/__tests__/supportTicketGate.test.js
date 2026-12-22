import { describe, it, expect } from "vitest";
import fs from "node:fs";
const sql = fs.readFileSync("supabase/migrations/20261222080000_support_ticket_role_gate.sql", "utf8").replace(/--.*$/gm, "");
describe("support ticket gate migration", () => {
  it("alters the three policies, revokes anon on both helpers and drops nothing", () => {
    for (const t of ["support_ticket", "ticket_message", "ticket_attachment"]) expect(sql).toMatch(new RegExp(`alter policy authenticated_all on public\\.${t}`));
    expect((sql.match(/revoke all on function/g) || []).length).toBe(2);
    expect(sql).not.toMatch(/\bdrop\b/i);
  });
  it("lists the owner's all-tickets roles", () => {
    for (const r of ["executive_director", "app_manager", "office_manager", "it_department"]) expect(sql).toContain(`'${r}'`);
  });
});
