// @vitest-environment jsdom
// The Pharmacy card on the MAR tab (desktop MARTab and the phone MARTab): pick, save, reload, "Other", shared edits,
// read-only seats. Backed by an in-memory fake of the two entities, so "reload" = unmount and mount again over the same store.
import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import fs from "node:fs";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// The phone MARTab (like most mobile files) relies on the app build's automatic JSX runtime; vitest needs React in scope.
globalThis.React = React;

const auth = vi.hoisted(() => ({ value: {} }));
const store = vi.hoisted(() => ({ pharmacies: [], residents: {}, calls: [] }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => auth.value }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: () => {} }) }));
vi.mock("@/lib/pharmacyApi", () => ({
  overseerSetResidentPharmacy: async (id, choice, other) => {
    store.calls.push(["overseer_set_resident_pharmacy", id, choice, choice === "__other__" ? other?.name ?? null : null]);
    const r = store.residents[id];
    if (choice === "__other__") Object.assign(r, { pharmacy_id: null, pharmacy_other_name: other.name });
    else Object.assign(r, { pharmacy_id: choice || null, pharmacy_other_name: null });
    return { ok: true };
  },
}));
vi.mock("@/api/base44Client", () => ({
  base44: { entities: {
    Pharmacy: {
      list: async () => store.pharmacies.map((p) => ({ ...p })),
      update: async (id, data) => {
        store.calls.push(["Pharmacy.update", id, data]);
        const p = store.pharmacies.find((x) => x.id === id);
        Object.assign(p, data);
        return { ...p };
      },
    },
    Resident: {
      get: async (id) => ({ ...store.residents[id] }),
      update: async (id, data) => {
        store.calls.push(["Resident.update", id, data]);
        Object.assign(store.residents[id], data);
        return { ...store.residents[id] };
      },
    },
    Medication: { filter: async () => [], create: async () => ({}), update: async () => ({}), delete: async () => ({}) },
    MedicationLog: { filter: async () => [], create: async () => ({}), delete: async () => ({}) },
  } },
}));

import PharmacyCard from "@/components/care/PharmacyCard";
import MARTab from "@/components/care/MARTab";
import MobileMARTab from "@/components/mobile/residents/tabs/MARTab";

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 40)); });
const blank = { pharmacy_id: null, pharmacy_other_name: null, pharmacy_other_address: null, pharmacy_other_phone: null, pharmacy_other_fax: null, pharmacy_other_email: null };

let root, host, qc;
function seed() {
  store.calls = [];
  store.pharmacies = [
    { id: "p-kaiser", name: "Kaiser", address: null, phone: null, fax: null, email: null, sort_order: 10, is_active: true },
    { id: "p-va", name: "VA", address: null, phone: null, fax: null, email: null, sort_order: 20, is_active: true },
  ];
  store.residents = { r1: { id: "r1", ...blank }, r2: { id: "r2", ...blank } };
}
function setAuth(role, platform = "user") {
  auth.value = { actualUser: { role: platform }, actualFunctionalRole: role, user: { email: "x@x" } };
}
async function mount(node) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => { root.render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>); });
  await flush();
}
async function unmount() { await act(async () => { root.unmount(); }); host.remove(); root = host = null; }
async function choose(value) {
  const sel = host.querySelector("select");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(sel, value);
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function type(id, value) {
  const el = host.querySelector(`#${id}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const saveBtn = () => [...host.querySelectorAll("button")].find((b) => b.textContent.includes("Save pharmacy"));
async function save() { await act(async () => { saveBtn().click(); }); await flush(); }

beforeEach(async () => { if (root) await unmount(); seed(); });

describe("Pharmacy card: pick, save, reload", () => {
  it("lists the shared pharmacies plus Other, and saving a pick survives a reload", async () => {
    setAuth("home_director");
    await mount(<PharmacyCard residentId="r1" />);
    const labels = [...host.querySelectorAll("option")].map((o) => o.textContent);
    expect(labels).toEqual(["Not recorded", "Kaiser", "VA", "Other"]);

    await choose("p-va");
    await save();
    expect(store.calls).toEqual([["Resident.update", "r1", { ...blank, pharmacy_id: "p-va" }]]);

    await unmount();                        // "reload"
    await mount(<PharmacyCard residentId="r1" />);
    expect(host.querySelector("select").value).toBe("p-va");
    expect(host.querySelector("select").options[host.querySelector("select").selectedIndex].textContent).toBe("VA");
  });

  it("empty contact boxes are shown and editable (not hidden)", async () => {
    setAuth("home_director");
    await mount(<PharmacyCard residentId="r1" />);
    await choose("p-kaiser");
    for (const f of ["address", "phone", "fax", "email"]) {
      const el = host.querySelector(`#pharmacy-desktop-${f}`);
      expect(el, f).toBeTruthy();
      expect(el.value).toBe("");
      expect(el.disabled).toBe(false);
    }
  });
});

describe("Pharmacy card: Other", () => {
  it("choosing Other shows a write-in name line plus the four boxes; saving stores them on the resident only", async () => {
    setAuth("resident_services_coordinator");
    await mount(<PharmacyCard residentId="r1" />);
    expect(host.querySelector("#pharmacy-desktop-other-name")).toBeNull();
    await choose("__other__");
    expect(host.querySelector("#pharmacy-desktop-other-name")).toBeTruthy();
    for (const f of ["address", "phone", "fax", "email"]) expect(host.querySelector(`#pharmacy-desktop-${f}`)).toBeTruthy();

    // a name is required
    await type("pharmacy-desktop-phone", "916-555-0100");
    await save();
    expect(store.calls).toEqual([]);
    expect(host.querySelector('[role="alert"]').textContent).toMatch(/name/i);

    await type("pharmacy-desktop-other-name", "Corner Drug");
    await save();
    expect(store.calls).toEqual([["Resident.update", "r1", {
      pharmacy_id: null, pharmacy_other_name: "Corner Drug", pharmacy_other_address: null,
      pharmacy_other_phone: "916-555-0100", pharmacy_other_fax: null, pharmacy_other_email: null,
    }]]);
    expect(store.pharmacies.every((p) => p.phone === null)).toBe(true);   // the shared list is untouched

    await unmount();
    await mount(<PharmacyCard residentId="r1" />);
    expect(host.querySelector("select").value).toBe("__other__");
    expect(host.querySelector("#pharmacy-desktop-other-name").value).toBe("Corner Drug");
    expect(host.querySelector("#pharmacy-desktop-phone").value).toBe("916-555-0100");
  });

  it("switching from Other to a listed pharmacy clears the write-in values (database CHECK)", async () => {
    setAuth("home_director");
    store.residents.r1 = { id: "r1", ...blank, pharmacy_other_name: "Corner Drug", pharmacy_other_phone: "1" };
    await mount(<PharmacyCard residentId="r1" />);
    expect(host.querySelector("select").value).toBe("__other__");
    await choose("p-kaiser");
    await save();
    expect(store.calls[0][2]).toEqual({ ...blank, pharmacy_id: "p-kaiser" });
  });
});

describe("Pharmacy card: shared edits", () => {
  it("editing a pharmacy's details saves to the pharmacy row and shows on every resident who uses it", async () => {
    setAuth("executive_director");
    store.residents.r1.pharmacy_id = "p-kaiser";
    store.residents.r2.pharmacy_id = "p-kaiser";
    await mount(<PharmacyCard residentId="r1" />);
    await type("pharmacy-desktop-address", "10 Rx Way, Sacramento");
    await type("pharmacy-desktop-phone", "916-555-0111");
    await type("pharmacy-desktop-fax", "916-555-0112");
    await type("pharmacy-desktop-email", "rx@kp.example");
    await save();
    expect(store.calls).toEqual([["Pharmacy.update", "p-kaiser", {
      address: "10 Rx Way, Sacramento", phone: "916-555-0111", fax: "916-555-0112", email: "rx@kp.example",
    }]]);                                    // residents are not rewritten: the choice did not change

    await unmount();
    await mount(<PharmacyCard residentId="r2" />);   // a different resident on the same pharmacy
    expect(host.querySelector("#pharmacy-desktop-address").value).toBe("10 Rx Way, Sacramento");
    expect(host.querySelector("#pharmacy-desktop-phone").value).toBe("916-555-0111");
    expect(host.querySelector("#pharmacy-desktop-fax").value).toBe("916-555-0112");
    expect(host.querySelector("#pharmacy-desktop-email").value).toBe("rx@kp.example");
  });
});

describe("Pharmacy card: who may edit", () => {
  async function expectReadOnly(role, platform) {
    setAuth(role, platform);
    store.residents.r1.pharmacy_id = "p-kaiser";
    store.pharmacies[0].phone = "916-555-0111";
    await mount(<PharmacyCard residentId="r1" />);
    expect(host.querySelector("select").disabled).toBe(true);
    expect(host.querySelector("select").value).toBe("p-kaiser");
    const phone = host.querySelector("#pharmacy-desktop-phone");
    expect(phone.value).toBe("916-555-0111");      // still shown
    expect(phone.disabled).toBe(true);
    expect(host.querySelector("#pharmacy-desktop-fax")).toBeTruthy();   // empty boxes still shown
    expect(saveBtn()).toBeUndefined();
  }
  it("the Administrator Overseer picks her resident's pharmacy through the overseer function, never a direct resident write", async () => {
    setAuth("home_overseer");
    store.pharmacies[0].phone = "916-555-0111";
    await mount(<PharmacyCard residentId="r1" />);
    expect(host.querySelector("select").disabled).toBe(false);
    expect(host.textContent).not.toContain("(view only)");
    await choose("p-kaiser");
    // the shared list's contact boxes stay locked for her
    expect(host.querySelector("#pharmacy-desktop-phone").disabled).toBe(true);
    await save();
    expect(store.calls).toEqual([["overseer_set_resident_pharmacy", "r1", "p-kaiser", null]]);
    await unmount();
    await mount(<PharmacyCard residentId="r1" />);
    expect(host.querySelector("select").value).toBe("p-kaiser");
  });
  it("the Administrator Overseer can write in an Other pharmacy for her resident", async () => {
    setAuth("home_overseer");
    await mount(<PharmacyCard residentId="r1" />);
    await choose("__other__");
    await type("pharmacy-desktop-other-name", "Corner Drug");
    await save();
    expect(store.calls).toEqual([["overseer_set_resident_pharmacy", "r1", "__other__", "Corner Drug"]]);
  });
  it("a caregiver sees it read-only", () => expectReadOnly("caregiver"));
  it("a placement agent sees it read-only", () => expectReadOnly("placement_agent"));
  it("an accounting manager sees it read-only (not in the medication-edit rule)", () => expectReadOnly("accounting_manager"));
});

describe("both MAR tabs carry the card", () => {
  it("desktop MARTab shows the Pharmacy card above the medication list", async () => {
    setAuth("home_director");
    await mount(<MARTab residentId="r1" />);
    expect(host.querySelector('[data-testid="pharmacy-card"]')).toBeTruthy();
    expect(host.textContent).toContain("Pharmacy");
  });
  it("phone MARTab shows the card even with no medications, with the phone-sized controls", async () => {
    setAuth("home_director");
    await mount(<MobileMARTab resident={{ id: "r1" }} />);
    expect(host.querySelector('[data-testid="pharmacy-card"]')).toBeTruthy();
    expect(host.querySelector("#pharmacy-mobile-choice")).toBeTruthy();
    expect(host.textContent).toContain("No active medications");
    await choose("p-va");
    await save();
    expect(store.calls[0]).toEqual(["Resident.update", "r1", { ...blank, pharmacy_id: "p-va" }]);
  });
  it("neither tab file touches the medication entities for the pharmacy card", () => {
    const card = fs.readFileSync("src/components/care/PharmacyCard.jsx", "utf8");
    expect(card).not.toMatch(/Medication|MedicationLog/);
  });
});
