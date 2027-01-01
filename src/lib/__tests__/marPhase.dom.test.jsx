// @vitest-environment jsdom
// MAR phase 1 (owner decision 2026-12-02): paper is the record. The overseer may add and edit medications (owner decision
// 2027-01-01) but never delete one or log a dose, and the old Log button / mobile "Record administration" button are hidden for every role.
import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import fs from "node:fs";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const auth = vi.hoisted(() => ({ value: { actualUser: { role: "user" }, actualFunctionalRole: "home_overseer", user: { email: "x@x" } } }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => auth.value }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: () => {} }) }));
vi.mock("@/api/base44Client", () => ({
  base44: { entities: {
    Medication: { filter: async () => [{ id: "m1", resident_id: "r1", medication_name: "Test med", dosage: "5 mg", frequency: "daily", route: "oral", status: "active" }],
                  create: async () => ({}), update: async () => ({}), delete: async () => ({}) },
    MedicationLog: { filter: async () => [], create: async () => ({}), delete: async () => ({}) },
  } },
}));

import MARTab from "@/components/care/MARTab";
import { MAR_LOG_BUTTONS_ENABLED, OVERSEER_MAR_EDIT_ENABLED, canOverseerEditMar } from "@/lib/marPhase";

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 40)); });
let root, host;
async function mountAs(role, platform = "user") {
  auth.value = { actualUser: { role: platform }, actualFunctionalRole: role, user: { email: "x@x" } };
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => { root.render(<QueryClientProvider client={qc}><MARTab residentId="r1" /></QueryClientProvider>); });
  await flush();
  return host;
}
const hasButtonText = (el, t) => [...el.querySelectorAll("button")].some((b) => b.textContent.trim() === t || b.textContent.includes(t));
beforeEach(() => { if (root) act(() => root.unmount()); if (host) host.remove(); root = host = null; });

describe("phase-1 switches", () => {
  it("dose logging is off for everyone; overseer add and edit is on", () => {
    expect(MAR_LOG_BUTTONS_ENABLED).toBe(false);
    expect(OVERSEER_MAR_EDIT_ENABLED).toBe(true);
    expect(canOverseerEditMar()).toBe(true);
  });
});

describe("desktop MAR tab", () => {
  it("overseer: has Add and Edit, and no Log or Delete", async () => {
    const el = await mountAs("home_overseer");
    expect(el.textContent).toContain("Test med");
    expect(hasButtonText(el, "Add Medication")).toBe(true);
    expect(hasButtonText(el, "Log")).toBe(false);
    expect(el.querySelector('button[title="Edit medication"]')).not.toBeNull();
    expect(el.querySelector('button[title="Delete medication"]')).toBeNull();
  });
  it("overseer: the pencil opens the edit form with the medication filled in", async () => {
    const el = await mountAs("home_overseer");
    await act(async () => { el.querySelector('button[title="Edit medication"]').click(); });
    await flush();
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("Edit Medication");
    expect([...dialog.querySelectorAll("input")].some((i) => i.value === "Test med")).toBe(true);
  });
  it("overseer: Add Medication opens the add form", async () => {
    const el = await mountAs("home_overseer");
    await act(async () => { [...el.querySelectorAll("button")].find((b) => b.textContent.includes("Add Medication")).click(); });
    await flush();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Add Medication");
  });
  it("home director: keeps Add and Edit, and the Log button is hidden too", async () => {
    const el = await mountAs("home_director");
    expect(el.textContent).toContain("Test med");
    expect(hasButtonText(el, "Add Medication")).toBe(true);
    expect(el.querySelector('button[title="Edit medication"]')).not.toBeNull();
    expect(hasButtonText(el, "Log")).toBe(false);
  });
});

describe("mobile MAR tab (source)", () => {
  const src = fs.readFileSync("src/components/mobile/residents/tabs/MARTab.jsx", "utf8");
  it("the Record administration button only renders when logging is enabled and the viewer is not the overseer", () => {
    expect(src).toMatch(/MAR_LOG_BUTTONS_ENABLED && !isOverseer/);
    expect(src).toMatch(/isOverseer = actualFunctionalRole === "home_overseer"/);
  });
});
