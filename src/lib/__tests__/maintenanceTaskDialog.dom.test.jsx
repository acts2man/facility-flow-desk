// @vitest-environment jsdom
// The New task dialog's field layout for the Maintenance type: the Assign to picker is hidden, the line
// "Goes to the Maintenance Primary" shows, and save needs no assignee. Edit (type locked) is unchanged.
import { describe, it, expect, vi, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = window.matchMedia || ((q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));

vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: vi.fn(), from: vi.fn(), auth: { getSession: async () => ({ data: {} }) } } }));

import { TaskFormFields, taskFormValid } from "@/pages/Tasks.jsx";

const USERS = [{ id: "u1", first_name: "Ann", last_name: "Lee", email: "ann@x.com" }];
const base = {
  task_type: "task", assigned_to: "", title: "Fix gate", due_date: "2026-12-10", acceptance_criteria: "Gate latches",
  reviewer_id: "", priority: "normal", description: "", resident_id: "", facility_id: "",
  approval_category: "", approval_amount: "", approval_recurrence: "", requested_approver_id: "",
  error_what_wrong: "", error_what_affected: "", error_made_by: "", error_type: "", attachment_files: [],
};

let container, root;
async function render(form, props = {}) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <TaskFormFields form={form} set={() => {}} activeUsers={USERS} roleFor={() => "Staff"} residents={[]} facilities={[]} allowDepartments {...props} />,
    );
  });
  return container.textContent;
}
afterEach(() => { if (root) act(() => root.unmount()); container?.remove(); root = null; });

describe("New task dialog: Maintenance", () => {
  it("hides Assign to and says where it goes", async () => {
    const text = await render({ ...base, task_type: "maintenance_request" });
    expect(text).toContain("Goes to the Maintenance Primary");
    expect(text).not.toContain("Assign to");
  });
  it("shows Assign to for an ordinary task, with no Maintenance line", async () => {
    const text = await render(base);
    expect(text).toContain("Assign to");
    expect(text).not.toContain("Goes to the Maintenance Primary");
  });
  it("an edit of an existing maintenance task keeps the assignee select (type is locked)", async () => {
    const text = await render({ ...base, task_type: "maintenance_request" }, { lockTaskType: true });
    expect(text).toContain("Assign to");
    expect(text).not.toContain("Goes to the Maintenance Primary");
  });
});

describe("taskFormValid for Maintenance", () => {
  it("needs no assignee", () => {
    expect(taskFormValid({ ...base, task_type: "maintenance_request", assigned_to: "" })).toBe(true);
  });
  it("still needs title, due date and acceptance criteria", () => {
    expect(taskFormValid({ ...base, task_type: "maintenance_request", title: " " })).toBe(false);
    expect(taskFormValid({ ...base, task_type: "maintenance_request", due_date: "" })).toBe(false);
    expect(taskFormValid({ ...base, task_type: "maintenance_request", acceptance_criteria: "" })).toBe(false);
  });
  it("an ordinary task still needs an assignee", () => {
    expect(taskFormValid({ ...base, assigned_to: "" })).toBe(false);
    expect(taskFormValid({ ...base, assigned_to: "u1" })).toBe(true);
  });
});
