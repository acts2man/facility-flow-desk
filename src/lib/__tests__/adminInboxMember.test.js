import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { setAdminInboxMember } from "@/lib/adminInboxGrant";
import { getAccessibleDepartments } from "@/lib/threadAccess";

afterEach(() => setAdminInboxMember(false));

describe("named Admin inbox member", () => {
  const user = { role: "user", departments: [] };
  it("a Team Lead without the grant never sees Admin", () => {
    expect(getAccessibleDepartments(user, "compliance_manager")).not.toContain("admin");
  });
  it("a member sees Admin and nothing else extra", () => {
    setAdminInboxMember(true);
    expect(getAccessibleDepartments(user, "compliance_manager")).toEqual(["admin"]);
  });
  it("clearing (view as) removes it", () => {
    setAdminInboxMember(true);
    setAdminInboxMember(false);
    expect(getAccessibleDepartments(user, "compliance_manager")).not.toContain("admin");
  });
});

describe("admin inbox migration", () => {
  const sql = fs.readFileSync(
    path.resolve(__dirname, "../../../supabase/migrations/20261225133000_admin_inbox_member.sql"), "utf8");
  it("locks the table and seeds one login by id", () => {
    expect(sql).toMatch(/alter table public\.admin_inbox_member enable row level security/);
    expect(sql).toMatch(/revoke all on public\.admin_inbox_member from public, anon, authenticated/);
    expect((sql.match(/insert into public\.admin_inbox_member/g) || []).length).toBe(1);
    expect(sql).toMatch(/'89ee67c1-c54a-499b-856b-17b54e37dea9'/);
    expect(sql).not.toMatch(/@/);
    expect(sql).toMatch(/revoke all on function public\.my_admin_inbox_access\(\) from public, anon/);
  });
});
