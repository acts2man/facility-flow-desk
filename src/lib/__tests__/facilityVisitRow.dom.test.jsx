// @vitest-environment jsdom
// Owner request 2026-12-29: a saved visit shows as one header line; a click on the header shows everything, including
// its files (openable), and a licensing seat can delete it. Newest visit first.
import React from "react";
import { describe, it, expect, vi } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import fs from "node:fs";

vi.mock("@/lib/facilityVisitsApi", () => ({
  listVisitOnsite: vi.fn(async () => [{ staff_id: "s1", display_name: "Ann Admin" }]),
}));
vi.mock("@/components/carehome/operations/FacilityDocuments", () => ({
  default: ({ entityType, entityId, readOnly }) => <div data-docs={`${entityType}:${entityId}:${readOnly ? "ro" : "rw"}`}>DOCS</div>,
}));
vi.mock("@/components/carehome/PenaltyFileLinks", () => ({ default: ({ files }) => <div>PENALTY FILES {files.length}</div> }));
const { VisitRow } = await import("@/components/carehome/FacilityVisitsTab");

const visit = {
  id: "v1", visit_date: "2025-02-19", visit_agency: "licensing", cited: true, notes: "Evaluator walked the home.", lpa_name: "Pat Evaluator",
  deficiencies: [
    { id: "c1", regulation_title: "Resident records", section_cited: "87506(a)", deficiency_type: "type_b", status: "open",
      poc_text: "Sign the agreement.", poc_due_date: "2025-03-05", task_id: "t1" },
    { id: "c2", regulation_title: "Fire clearance", deficiency_type: "type_a", status: "cleared", poc_due_date: "2025-02-21" },
  ],
};

async function mount(props) {
  const el = document.createElement("div");
  document.body.innerHTML = "";
  document.body.appendChild(el);
  const root = createRoot(el);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const render = async (p) => act(async () => {
    root.render(<QueryClientProvider client={qc}><MemoryRouter><VisitRow v={visit} facilityId="f1" today="2025-03-01"
      penalty={{ id: "p1", amount: 500, due_date: "2025-03-20", status: "awaiting_invoice", files: [{ id: "x", kind: "notice" }] }}
      nameById={new Map()} earlier={[]} canDocs canDelete onEdit={() => {}} {...p} /></MemoryRouter></QueryClientProvider>);
  });
  await render(props);
  return render;
}

describe("visit row", () => {
  it("collapsed shows only the header line", async () => {
    await mount({ expanded: false, onToggle: () => {}, onDelete: () => {} });
    const text = document.body.textContent;
    expect(text).toContain("02/19/2025");
    expect(text).toContain("Cited");
    expect(text).toContain("2 citations · 1 open");
    expect(text).toContain("Civil penalty $500.00");
    expect(text).not.toContain("Sign the agreement.");
    expect(text).not.toContain("DOCS");
  });

  it("clicking the header asks to expand; expanded shows citations, on-site, penalty files and the visit's files", async () => {
    const toggle = vi.fn();
    const render = await mount({ expanded: false, onToggle: toggle, onDelete: () => {} });
    const header = document.querySelector("button[aria-expanded]");
    await act(async () => { header.click(); });
    expect(toggle).toHaveBeenCalledTimes(1);
    await render({ expanded: true, onToggle: toggle, onDelete: () => {} });
    await act(async () => { await new Promise(r => setTimeout(r, 0)); });
    const text = document.body.textContent;
    expect(text).toContain("Sign the agreement.");
    expect(text).toContain("Evaluator: Pat Evaluator");
    expect(text).toContain("On site: Ann Admin");
    expect(text).toContain("PENALTY FILES 1");
    expect(document.querySelector("[data-docs]").getAttribute("data-docs")).toBe("licensing_visit:v1:rw");
    expect(document.querySelector('a[href="/tasks?task=t1"]')).not.toBeNull();
    expect(text).toContain("No task yet");
  });

  it("files are view-only for a seat that cannot manage them, and Delete shows only for the licensing seats", async () => {
    const del = vi.fn();
    await mount({ expanded: true, canDocs: false, canDelete: false, onToggle: () => {}, onDelete: del });
    expect(document.querySelector("[data-docs]").getAttribute("data-docs")).toBe("licensing_visit:v1:ro");
    expect(document.querySelector('[aria-label="Delete visit"]')).toBeNull();
    await mount({ expanded: false, canDelete: true, onToggle: () => {}, onDelete: del });
    await act(async () => { document.querySelector('[aria-label="Delete visit"]').click(); });
    expect(del).toHaveBeenCalledTimes(1);
  });
});

describe("visit list wiring", () => {
  const src = fs.readFileSync("src/components/carehome/FacilityVisitsTab.jsx", "utf8");
  const api = fs.readFileSync("src/lib/facilityVisitsApi.js", "utf8");
  it("the list is sorted by visit date and deletes through the database function, never a direct table delete", () => {
    expect(src).toContain("sortVisitsByDate(visitsQ.data || [])");
    expect(src).toContain("await deleteVisit(deleting.id)");
    expect(api).toContain('rpc("facility_visit_delete", { p_visit: visitId })');
    expect(api).not.toMatch(/from\("facility_licensing_visit"\)\s*\.delete/);
  });
});
