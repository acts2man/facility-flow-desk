import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  TASK_TYPE_MAINTENANCE,
  TASK_TYPE_OPTIONS,
  TASK_TYPE_FILTER_OPTIONS,
  taskTypeBucket,
  taskTypeLabel,
} from "@/lib/taskTypes";

const mig = readFileSync(new URL("../../../supabase/migrations/20261208001700_maintenance_request_owner.sql", import.meta.url), "utf8");
const page = readFileSync(new URL("../../pages/Tasks.jsx", import.meta.url), "utf8");
const strip = (sql) => sql.replace(/--[^\n]*/g, "");

describe("Maintenance task type vocabulary", () => {
  it("uses its own value, never the walkthrough's", () => {
    expect(TASK_TYPE_MAINTENANCE).toBe("maintenance_request");
    expect(TASK_TYPE_MAINTENANCE).not.toBe("walkthrough_item");
  });
  it("is offered to create, last, and appears in the Type filter once", () => {
    const values = TASK_TYPE_OPTIONS.map((o) => o.value);
    expect(values[values.length - 1]).toBe(TASK_TYPE_MAINTENANCE);
    expect(TASK_TYPE_OPTIONS.find((o) => o.value === TASK_TYPE_MAINTENANCE).label).toBe("Maintenance");
    expect(TASK_TYPE_FILTER_OPTIONS.filter((o) => o.value === TASK_TYPE_MAINTENANCE)).toHaveLength(1);
  });
  it("is its own filter bucket with its own label (not folded into Task)", () => {
    const t = { task_type: TASK_TYPE_MAINTENANCE };
    expect(taskTypeBucket(t)).toBe(TASK_TYPE_MAINTENANCE);
    expect(taskTypeLabel(t)).toBe("Maintenance");
    expect(taskTypeBucket({ task_type: "walkthrough_item" })).toBe("task");
  });
});

describe("maintenance_request_owner migration", () => {
  const sql = strip(mig);
  it("is a read-only security definer wrapper with a fixed search_path", () => {
    expect(sql).toMatch(/create or replace function public\.maintenance_request_owner\(\) returns uuid/);
    expect(sql).toMatch(/stable security definer set search_path = public/);
    expect(sql).toMatch(/select public\.overseer__repair_owner\(\)/);
    expect(sql).not.toMatch(/\b(insert|update|delete|truncate|drop|alter)\b/i);
  });
  it("revokes PUBLIC and anon and grants only authenticated and service_role", () => {
    expect(sql).toMatch(/revoke all on function public\.maintenance_request_owner\(\) from public, anon;/);
    expect(sql).toMatch(/grant execute on function public\.maintenance_request_owner\(\) to authenticated, service_role;/);
  });
  it("touches none of the walkthrough repair objects", () => {
    for (const name of ["task_walkthrough_item_guard", "maintenance_repair_list", "maintenance_take_over", "maintenance_close", "overseer_repair_state"]) {
      expect(sql).not.toContain(name);
    }
  });
});

describe("create path in Tasks.jsx", () => {
  it("asks the database for the Primary before uploading or writing anything", () => {
    const iAsk = page.indexOf("getMaintenanceRequestOwner()");
    const iUpload = page.indexOf("await attachFilesToCreatedTask({"); // the create-task dialog's upload: files go into the task's own folder AFTER the task exists
    const iCreate = page.indexOf("base44.entities.Task.create({");
    expect(iAsk).toBeGreaterThan(0);
    expect(iUpload).toBeGreaterThan(0); // fail loudly if the upload call is renamed again, rather than comparing against -1
    expect(iAsk).toBeLessThan(iCreate);
    expect(iCreate).toBeLessThan(iUpload);
    expect(page).toMatch(/if \(!maintenanceOwnerId\) throw new Error\(MAINTENANCE_NO_OWNER_MESSAGE\)/);
  });
  it("assigns to the database's answer, never to form.assigned_to, and stamps the type", () => {
    expect(page).toMatch(/: isMaintenance\s*\? maintenanceOwnerId/);
    expect(page).toMatch(/task_type: isMaintenance \? TASK_TYPE_MAINTENANCE : TASK_TYPE_TASK/);
  });
});
