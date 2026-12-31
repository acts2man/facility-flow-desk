import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolveDepartmentRecipients } from "../taskDepartments";

const users = [
  { id: "a", email: "a@x", is_active: true },
  { id: "b", email: "b@x", is_active: true },
  { id: "c", email: "c@x", is_active: false },
  { id: "d", email: "d@x", is_active: true, exclude_from_task_assignment: true },
  { id: "e", email: "e@x", is_active: true },
];
const roles = { a: ["accounting_manager"], b: ["office_manager", "accounting_manager"], c: ["accounting_manager"], d: ["accounting_manager"], e: ["placement_agent"] };
const rolesFor = (u) => roles[u.id] || [];

describe("department recipients", () => {
  it("includes primary and additional role holders, skips inactive and opted-out", () => {
    const r = resolveDepartmentRecipients({ departmentKey: "accounting", config: {}, users, rolesFor });
    expect(r.map((u) => u.id).sort()).toEqual(["a", "b"]);
  });
  it("puts the configured default first", () => {
    const r = resolveDepartmentRecipients({ departmentKey: "accounting", config: { task_department_default_accounting: "b@x" }, users, rolesFor });
    expect(r[0].id).toBe("b");
  });
  it("migration closes siblings only for department_task", () => {
    const sql = readFileSync(new URL("../../../supabase/migrations/20261231063000_department_task_shared_close.sql", import.meta.url), "utf8");
    expect(sql).toMatch(/source_entity_type = 'department_task'/);
    expect(sql).toMatch(/revoke all on function public.task_close_department_task_siblings/);
  });
});
