// @vitest-environment jsdom
// Care-home Checklist / To-Do (2026-12-15): the tabs read the live `task` table by the home's facility_id (they used
// to read the dead `ComplianceTask` table and always showed nothing), and a photo is added to task.attachments on the
// path care_home_task_photo_can_add() accepts, WITHOUT closing the task.
import { describe, it, expect, vi, afterEach } from "vitest";
import React from "react";
import fs from "node:fs";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const calls = vi.hoisted(() => ({ filter: [], update: [], upload: [] }));
const TASKS = vi.hoisted(() => [
  { id: "11111111-1111-1111-1111-111111111111", title: "Fix the gate", task_type: "walkthrough_item", status: "pending", due_date: "2026-12-01", attachments: [] },
  { id: "22222222-2222-2222-2222-222222222222", title: "Order gloves", task_type: "task", status: "approved", due_date: "2026-12-02", attachments: null },
  { id: "33333333-3333-3333-3333-333333333333", title: "Old thing", task_type: "task", status: "cancelled", due_date: "2026-11-01" },
  { id: "44444444-4444-4444-4444-444444444444", title: "", task_type: "mar_check_item", status: "in_progress", due_date: "2099-01-01", attachments: ["https://x/care-home-files/a.jpg"] },
]);

vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: () => {} }) }));
vi.mock("@/lib/dateLA", () => ({ todayLA: () => "2026-12-15" }));
vi.mock("@/api/base44Client", () => ({
  base44: {
    entities: {
      Task: {
        filter: async (q, ...rest) => { calls.filter.push([q, ...rest]); return TASKS; },
        update: async (id, data) => { calls.update.push([id, data]); return { id, ...data }; },
      },
    },
  },
}));
vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    storage: {
      from: (bucket) => ({
        upload: async (path) => { calls.upload.push([bucket, path]); return { error: null }; },
        getPublicUrl: (path) => ({ data: { publicUrl: `https://x/${bucket}/${path}` } }),
      }),
    },
  },
}));
vi.mock("@/lib/repairTaskIds", () => ({ repairTaskIdSet: async () => new Set(["11111111-1111-1111-1111-111111111111"]) }));
vi.mock("@/lib/supabaseStorageClient", () => ({ BUCKETS: { CARE_HOME_FILES: "care-home-files" } }));
vi.mock("@/components/ui/StorageLink", () => ({ default: ({ children }) => <a>{children}</a> }));

import ChecklistTab from "@/components/carehome/ChecklistTab";
import ToDoTab from "@/components/carehome/ToDoTab";
import * as rules from "@/lib/careHomeTasks";

let root, host;
const wait = (ms) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
async function mount(el) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => { root.render(<QueryClientProvider client={qc}><MemoryRouter>{el}</MemoryRouter></QueryClientProvider>); });
  await wait(60);
}
afterEach(async () => {
  if (root) await act(async () => { root.unmount(); });
  if (host) host.remove();
  root = host = null;
  calls.filter.length = 0; calls.update.length = 0; calls.upload.length = 0;
});
const HOME = { id: "care-home-row", facility_id: "fac-16" };
const rowTexts = () => [...document.querySelectorAll('[data-testid="care-home-task-row"]')].map((r) => r.textContent);

describe("careHomeTasks rules", () => {
  it("open, done, late and cancelled", () => {
    expect(rules.isOpen({ status: "rework" })).toBe(true);
    expect(rules.isDone({ status: "approved" })).toBe(true);
    expect(rules.isLate({ status: "pending", due_date: "2026-12-14" }, "2026-12-15")).toBe(true);
    expect(rules.isLate({ status: "approved", due_date: "2026-12-14" }, "2026-12-15")).toBe(false);
    expect(rules.countTasks(TASKS, "2026-12-15")).toEqual({ total: 3, open: 2, late: 1, done: 1 });
  });
  it("photo path matches the storage rule and refuses non-images", () => {
    const p = rules.photoPath(TASKS[0].id, { name: "IMG.HEIC" }, 1765780000000);
    expect(p).toBe(`care-home/${TASKS[0].id}/1765780000000-0.heic`);
    expect(/^care-home\/[0-9a-f-]{36}\/[0-9]{10,16}-0\.(jpg|jpeg|png|gif|webp|heic|heif|bmp|avif|tif|tiff)$/.test(p)).toBe(true);
    expect(rules.photoPath(TASKS[0].id, { name: "notes.pdf", type: "application/pdf" })).toBeNull();
    expect(rules.photoPath(TASKS[0].id, { name: "blob", type: "image/jpeg" })).toMatch(/-0\.jpg$/);
  });
  it("labels fall back to the kind", () => {
    expect(rules.taskLabel(TASKS[3])).toBe("MAR check");
    expect(rules.kindLabel({ task_type: null })).toBe("General");
  });
});

describe("tabs", () => {
  it("never reads the retired ComplianceTask table", () => {
    for (const f of ["ChecklistTab.jsx", "ToDoTab.jsx", "CareHomeTaskList.jsx"]) {
      expect(fs.readFileSync(`src/components/carehome/${f}`, "utf8")).not.toMatch(/ComplianceTask|care_home_id/);
    }
  });

  it("Checklist lists the home's tasks by facility_id, grouped, cancelled hidden", async () => {
    await mount(<ChecklistTab careHome={HOME} />);
    expect(calls.filter[0][0]).toEqual({ facility_id: "fac-16" });
    const text = document.body.textContent;
    expect(text).toContain("Walkthrough repairs");
    expect(text).toContain("Fix the gate");
    expect(text).toContain("Order gloves");
    expect(text).not.toContain("Old thing");
    expect(rowTexts()).toHaveLength(3);
  });

  it("To-Do shows only open tasks, oldest due first, with an Open task link", async () => {
    await mount(<ToDoTab careHome={HOME} />);
    const rows = rowTexts();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain("Fix the gate");
    expect(rows[0]).toContain("Late");
    expect(document.querySelector(`a[href="/tasks?task=${TASKS[0].id}"]`)).not.toBeNull();
  });

  it("a photo is uploaded and attached, and the task is NOT closed", async () => {
    await mount(<ToDoTab careHome={HOME} />);
    const input = document.querySelector('[data-testid="care-home-task-row"] input[type="file"]');
    const file = new File(["x"], "gate.jpg", { type: "image/jpeg" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    await wait(60);
    expect(calls.upload).toHaveLength(1);
    const [bucket, path] = calls.upload[0];
    expect(bucket).toBe("care-home-files");
    expect(path).toMatch(new RegExp(`^care-home/${TASKS[0].id}/[0-9]{10,16}-0\\.jpg$`));
    expect(calls.update).toHaveLength(1);
    const [id, data] = calls.update[0];
    expect(id).toBe(TASKS[0].id);
    expect(Object.keys(data)).toEqual(["attachments"]);
    expect(data.attachments).toEqual([`https://x/care-home-files/${path}`]);
  });

  it("a home with no facility makes no request", async () => {
    await mount(<ChecklistTab careHome={{ id: "x" }} />);
    expect(calls.filter).toHaveLength(0);
    expect(document.body.textContent).toContain("not linked to a facility");
  });
});
