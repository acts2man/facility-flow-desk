// @vitest-environment jsdom
// An overseer starts a new medication from a bottle photo. Invented labels only. Nothing is written until a person has chosen the
// route and start date, ticked that every box was checked, and pressed Add. Both AI buttons are hidden while their switch is off.
import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import fs from "node:fs";
import { createRoot } from "react-dom/client";
import { act, Simulate } from "react-dom/test-utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const h = vi.hoisted(() => ({ role: "home_overseer", scanOn: true, listOn: false, read: null, create: null, update: null }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ actualUser: { role: "user" }, actualFunctionalRole: h.role, user: { email: "x@x" } }) }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: () => {} }) }));
vi.mock("@/lib/bottleScanApi", () => ({ bottleScanEnabled: async () => h.scanOn, readBottle: async () => ({ ok: true, read: h.read }) }));
vi.mock("@/lib/medListImportApi", () => ({ medListReadEnabled: async () => h.listOn, fetchLists: async () => [], uploadAndReadList: async () => ({}), decideLine: async () => ({}), closeList: async () => ({}), listFileUrl: async () => "" }));
vi.mock("@/components/ui/select", () => ({
  Select: ({ value, onValueChange, children }) => <select data-testid="sel" value={value} onChange={(e) => onValueChange(e.target.value)}><option value="" />{children}</select>,
  SelectTrigger: () => null, SelectValue: () => null, SelectContent: ({ children }) => children, SelectItem: ({ value }) => <option value={value}>{value}</option>,
}));
vi.mock("@/api/base44Client", () => ({
  base44: { entities: {
    Medication: { filter: async () => [{ id: "m1", resident_id: "r1", medication_name: "Otherex", dosage: "5 mg", frequency: "daily", route: "oral", status: "active", prescription_number: "777" }],
                  create: (...a) => h.create(...a), update: (...a) => h.update(...a), delete: async () => ({}) },
    MedicationLog: { filter: async () => [] },
  } },
}));
import MARTab from "@/components/care/MARTab";

const READ = { isLabel: true, drugName: "EXAMPLOL ER", strength: "500 MG", directions: "TAKE 1 TABLET BY MOUTH TWICE DAILY", quantity: 60, refills: 0, rxNumber: "777",
  pharmacy: "Example Pharmacy", prescriber: null, dateFilled: "2027-01-02", discardAfter: null, daysSupply: null, unclear: [], legible: true, confidence: "high" };
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 40)); });
const btn = (t, el = document) => [...el.querySelectorAll("button")].find((b) => b.textContent.includes(t));
const box = (label) => [...document.querySelectorAll('[role="dialog"] label')].find((l) => l.textContent.startsWith(label)).parentElement.querySelector("input");
let root, host;
async function mount() {
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => { root.render(<QueryClientProvider client={qc}><MARTab residentId="r1" /></QueryClientProvider>); });
  await flush();
}
async function scanAndOpen() {
  await mount();
  const input = host.querySelector('input[capture="environment"]');
  await act(async () => { Simulate.change(input, { target: { files: [new File(["x"], "b.jpg", { type: "image/jpeg" })], value: "" } }); });
  await flush();
  await act(async () => { btn("Add as a new medication").click(); });
  await flush();
  return document.querySelector('[role="dialog"]');
}
beforeEach(() => {
  if (root) act(() => root.unmount()); if (host) host.remove(); root = host = null;
  h.role = "home_overseer"; h.scanOn = true; h.listOn = false; h.read = READ;
  h.create = vi.fn(async () => ({})); h.update = vi.fn(async () => ({}));
});

describe("new medication from a bottle photo", () => {
  it("fills the form as printed, leaves route and start date blank, and saves only after the person confirms", async () => {
    const dlg = await scanAndOpen();
    expect(box("Medication Name").value).toBe("EXAMPLOL ER");
    expect(box("Dosage").value).toBe("500 MG");
    expect(box("Frequency").value).toBe("TAKE 1 TABLET BY MOUTH TWICE DAILY");
    expect(box("Refills").value).toBe("0");
    expect(box("Expiration Date").value).toBe("");
    expect(box("Prescribing Physician").value).toBe("");
    expect(box("Start Date").value).toBe("");
    const route = dlg.querySelector('[data-testid="sel"]');
    expect(route.value).toBe("");
    expect(dlg.textContent).toContain("Rx number 777 is already on Otherex.");
    const add = btn("Add Medication", dlg);
    const tick = [...dlg.querySelectorAll("label")].find((l) => l.textContent.includes("I checked every box")).querySelector("input");
    await act(async () => { tick.click(); });
    expect(add.disabled).toBe(true);
    await act(async () => { Simulate.change(route, { target: { value: "oral" } }); });
    await act(async () => { Simulate.change(box("Start Date"), { target: { value: "2027-01-03" } }); });
    expect(tick.checked).toBe(false); // a change after the tick asks for the check again
    expect(add.disabled).toBe(true);
    expect(h.create).not.toHaveBeenCalled();
    await act(async () => { tick.click(); });
    await act(async () => { add.click(); });
    await flush();
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.create.mock.calls[0][0]).toMatchObject({ resident_id: "r1", medication_name: "EXAMPLOL ER", dosage: "500 MG", frequency: "TAKE 1 TABLET BY MOUTH TWICE DAILY", route: "oral", start_date: "2027-01-03", end_date: null, refills: 0, prescription_number: "777", status: "active" });
    expect(h.update).not.toHaveBeenCalled();
  });
  it("an unreadable strength comes up blank, is named, and blocks Add", async () => {
    h.read = { ...READ, strength: null, unclear: ["strength"], legible: false, confidence: "low" };
    const dlg = await scanAndOpen();
    expect(box("Dosage").value).toBe("");
    expect(dlg.textContent).toContain("Not readable on the label, left blank: strength.");
    expect(btn("Add Medication", dlg).disabled).toBe(true);
  });
  it("switches off: no scan button and no upload button, for an overseer or a home director", async () => {
    h.scanOn = false;
    for (const role of ["home_overseer", "home_director"]) {
      h.role = role; await mount();
      expect(host.textContent).not.toContain("Scan a bottle");
      expect(host.textContent).not.toContain("Upload updated list");
      act(() => root.unmount()); host.remove(); root = host = null;
    }
  });
  it("list switch on: the home director gets the upload button, the overseer still does not", async () => {
    h.listOn = true; h.role = "home_director"; await mount();
    expect(host.textContent).toContain("Upload updated list");
    act(() => root.unmount()); host.remove();
    h.role = "home_overseer"; await mount();
    expect(host.textContent).not.toContain("Upload updated list");
  });
});

describe("the server refuses before any model call", () => {
  it.each(["read-bottle-label", "read-med-list"])("%s", (f) => {
    const src = fs.readFileSync(`supabase/functions/${f}/index.ts`, "utf8");
    const off = src.indexOf('"switched_off") return json(');
    expect(off).toBeGreaterThan(0);
    expect(off).toBeLessThan(src.indexOf("api.anthropic.com/v1"));
  });
  it("the mobile MAR tab gives the overseer the scan card by the same rule", () => {
    expect(fs.readFileSync("src/components/mobile/residents/tabs/MARTab.jsx", "utf8")).toMatch(/BottleScanCard[^\n]*\|\| \(isOverseer && canOverseerEditMar\(\)\)/);
  });
});
