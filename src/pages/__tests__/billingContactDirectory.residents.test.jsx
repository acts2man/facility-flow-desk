// @vitest-environment jsdom
// Billing Contacts Directory — the "Residents (N)" block, the Homes line, the
// per-card Copy/CSV buttons and the two page-level payee service exports.
import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const contacts = [
  { id: "c6", name: "CEPS-6 (Last name Letters F-Hi): POC Maria", type: "payee_service", email: "m@ceps.org", status: "active", notes: null },
  { id: "c3", name: "CEPS-3 (Last name Letters A-B): POC Madeline", type: "payee_service", email: "", status: "active", notes: null },
  // Live has two rows named "Jim Moore (conservator)"; the "other" one has no
  // residents at all — the zero case.
  { id: "jm_other", name: "Jim Moore (conservator)", type: "other", email: "", status: "active", notes: null },
];

const facilities = [
  { id: "f1", name: "#22 Villa Natomas Elderly Care", display_name: "Villa Natomas Elderly Care", home_number: "22" },
  { id: "f2", name: "#28 Legacy Lane Senior Living III", display_name: "Legacy Lane Senior Living III", home_number: "28" },
  { id: "f3", name: "#18 Vita Bella Elderly Care III", display_name: "Vita Bella Elderly Care III", home_number: "18" },
];

const residents = [
  { id: "r1", first_name: "Cheryl", last_name: "Faacks", status: "active", assigned_facility_id: "f1" },
  { id: "r2", first_name: "Candy", last_name: "French", status: "active", assigned_facility_id: "f2" },
  { id: "r3", first_name: "Gone", last_name: "Zeller", status: "discharged", assigned_facility_id: "f1" },
  { id: "r4", first_name: "Donna", last_name: "Betzhold", status: "active", assigned_facility_id: "f3" },
];

const billingProfiles = [
  { id: "p1", resident_id: "r1", billing_contact_id: "c6", status: "active" },
  { id: "p2", resident_id: "r2", billing_contact_id: "c6", status: "active" },
  { id: "p3", resident_id: "r3", billing_contact_id: "c6", status: "active" },
  { id: "p4", resident_id: "r4", billing_contact_id: "c3", status: "active" },
];

vi.mock("@/api/base44Client", () => ({
  base44: {
    entities: {
      BillingContact: { list: async () => contacts, update: vi.fn(), create: vi.fn(), delete: vi.fn() },
      BillingProfile: { list: async () => billingProfiles },
      Resident: { list: async () => residents },
      Facility: { list: async () => facilities },
    },
  },
}));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast() {} }) }));
vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }) => (open ? <div data-dialog>{children}</div> : null),
  DialogContent: ({ children }) => <div>{children}</div>,
  DialogHeader: ({ children }) => <div>{children}</div>,
  DialogTitle: ({ children }) => <h2>{children}</h2>,
  DialogFooter: ({ children }) => <div>{children}</div>,
}));
vi.mock("react-router-dom", () => ({
  Link: ({ to, children, ...rest }) => <a href={to} {...rest}>{children}</a>,
}));

const csvCalls = [];
vi.mock("@/lib/reportExporters", () => ({
  exportCSV: (payload) => { csvCalls.push(payload); },
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let Page;
const copied = [];

beforeEach(async () => {
  csvCalls.length = 0;
  copied.length = 0;
  document.body.innerHTML = "";
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (t) => { copied.push(t); } },
  });
  ({ default: Page } = await import("@/pages/BillingContactDirectory"));
});

async function mount() {
  const el = document.createElement("div");
  document.body.appendChild(el);
  await act(async () => {
    createRoot(el).render(<QueryClientProvider client={new QueryClient()}><Page /></QueryClientProvider>);
  });
  await act(async () => { await new Promise(r => setTimeout(r, 20)); });
  return el;
}

const cards = (el) => [...el.querySelectorAll(".grid > div")];
const byText = (el, text) => [...el.querySelectorAll("button")].find(b => b.textContent.trim() === text);
const toggleIn = (card) => [...card.querySelectorAll("button")].find(b => /^Residents \(/.test(b.textContent.trim()));
const click = async (node) => { await act(async () => { node.click(); }); };

async function expandAll(el) {
  for (const card of cards(el)) {
    const t = toggleIn(card);
    if (t) await click(t);
  }
}

describe("residents on a billing contact card", () => {
  it("counts active residents and leaves discharged out by default", async () => {
    const el = await mount();
    const [ceps6, ceps3, jim] = cards(el);
    expect(toggleIn(ceps6).textContent).toContain("Residents (2)");
    expect(toggleIn(ceps3).textContent).toContain("Residents (1)");
    expect(toggleIn(jim).textContent).toContain("Residents (0)");
  });

  it("a contact with none shows Residents (0) and an empty-list message", async () => {
    const el = await mount();
    const jim = cards(el)[2];
    await click(toggleIn(jim));
    expect(jim.textContent).toContain("No active residents are linked to this contact.");
    expect(jim.querySelectorAll('a[href^="/residents/"]')).toHaveLength(0);
  });

  it("the list is collapsed until the row is clicked", async () => {
    const el = await mount();
    const ceps6 = cards(el)[0];
    expect(ceps6.textContent).not.toContain("Cheryl Faacks");
    await click(toggleIn(ceps6));
    expect(ceps6.textContent).toContain("Cheryl Faacks");
  });

  it("each line links to the resident and names the home and status", async () => {
    const el = await mount();
    const ceps6 = cards(el)[0];
    await click(toggleIn(ceps6));
    const links = [...ceps6.querySelectorAll('a[href^="/residents/"]')];
    expect(links.map(a => [a.getAttribute("href"), a.textContent])).toEqual([
      ["/residents/r1", "Cheryl Faacks"],
      ["/residents/r2", "Candy French"],
    ]);
    expect(ceps6.textContent).toContain("Villa Natomas Elderly Care");
    expect(ceps6.textContent).toContain("Legacy Lane Senior Living III");
    expect(ceps6.textContent).toContain("Active");
  });

  it("shows the home name, never the #NN home number", async () => {
    const el = await mount();
    await expandAll(el);
    expect(el.textContent).not.toContain("#22");
    expect(el.textContent).not.toContain("#28");
    expect(el.textContent).not.toContain("#18");
  });

  it("the Homes line is the distinct homes shown, alphabetical", async () => {
    const el = await mount();
    const ceps6 = cards(el)[0];
    await click(toggleIn(ceps6));
    expect(ceps6.textContent).toContain("Homes: Legacy Lane Senior Living III, Villa Natomas Elderly Care");
  });
});

describe("the discharged/deceased toggle", () => {
  it("adds the discharged resident and moves the count and the Homes line", async () => {
    const el = await mount();
    const ceps6 = cards(el)[0];
    await click(toggleIn(ceps6));
    expect(ceps6.textContent).not.toContain("Gone Zeller");

    const box = el.querySelector('input[type="checkbox"]');
    expect(box.checked).toBe(false);
    await click(box);
    expect(box.checked).toBe(true);

    const after = cards(el)[0];
    expect(toggleIn(after).textContent).toContain("Residents (3)");
    expect(after.textContent).toContain("Gone Zeller");
    expect(after.textContent).toContain("Discharged");
    // Zeller shares Villa Natomas with Faacks, so the Homes line does not grow.
    expect(after.textContent).toContain("Homes: Legacy Lane Senior Living III, Villa Natomas Elderly Care");
  });
});

describe("per-card exports", () => {
  it("Download CSV sends Contact, Resident, Home, Status for that contact only", async () => {
    const el = await mount();
    const ceps6 = cards(el)[0];
    await click(toggleIn(ceps6));
    await click([...ceps6.querySelectorAll("button")].find(b => b.textContent.includes("Download CSV")));

    expect(csvCalls).toHaveLength(1);
    expect(csvCalls[0].headers).toEqual(["Contact", "Resident", "Home", "Status"]);
    expect(csvCalls[0].rows).toEqual([
      ["CEPS-6 (Last name Letters F-Hi): POC Maria", "Cheryl Faacks", "Villa Natomas Elderly Care", "Active"],
      ["CEPS-6 (Last name Letters F-Hi): POC Maria", "Candy French", "Legacy Lane Senior Living III", "Active"],
    ]);
    expect(csvCalls[0].filename).toBe("residents-ceps-6-last-name-letters-f-hi-poc-maria");
  });

  it("Copy list puts the residents, homes and statuses on the clipboard", async () => {
    const el = await mount();
    const ceps6 = cards(el)[0];
    await click(toggleIn(ceps6));
    await click([...ceps6.querySelectorAll("button")].find(b => b.textContent.includes("Copy list")));

    expect(copied).toHaveLength(1);
    expect(copied[0]).toContain("CEPS-6 (Last name Letters F-Hi): POC Maria — 2 residents");
    expect(copied[0]).toContain("Cheryl Faacks — Villa Natomas Elderly Care — Active");
    expect(copied[0]).toContain("Homes: Legacy Lane Senior Living III, Villa Natomas Elderly Care");
    expect(copied[0]).not.toContain("Gone Zeller");
  });

  it("Download CSV is disabled for a contact with no residents", async () => {
    const el = await mount();
    const jim = cards(el)[2];
    await click(toggleIn(jim));
    const btn = [...jim.querySelectorAll("button")].find(b => b.textContent.includes("Download CSV"));
    expect(btn.disabled).toBe(true);
  });
});

describe("page-level payee service exports", () => {
  it("Download all payee services covers both CEPS contacts and omits the 'other' one", async () => {
    const el = await mount();
    await click(byText(el, "Download all payee services"));

    expect(csvCalls).toHaveLength(1);
    expect(csvCalls[0].filename).toBe("payee-service-residents");
    expect(csvCalls[0].headers).toEqual(["Contact", "Resident", "Home", "Status"]);
    expect(csvCalls[0].rows).toEqual([
      ["CEPS-6 (Last name Letters F-Hi): POC Maria", "Cheryl Faacks", "Villa Natomas Elderly Care", "Active"],
      ["CEPS-6 (Last name Letters F-Hi): POC Maria", "Candy French", "Legacy Lane Senior Living III", "Active"],
      ["CEPS-3 (Last name Letters A-B): POC Madeline", "Donna Betzhold", "Vita Bella Elderly Care III", "Active"],
    ]);
    expect(csvCalls[0].rows.some(r => r[0] === "Jim Moore (conservator)")).toBe(false);
  });

  it("Homes by contact lists each home once with the resident and their contact", async () => {
    const el = await mount();
    await click(byText(el, "Homes by contact"));

    const dialog = el.querySelector("[data-dialog]");
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain("Legacy Lane Senior Living III (1)");
    expect(dialog.textContent).toContain("Villa Natomas Elderly Care (1)");
    expect(dialog.textContent).toContain("Vita Bella Elderly Care III (1)");
    expect(dialog.textContent).toContain("Candy French");
    expect(dialog.textContent).toContain("CEPS-6 (Last name Letters F-Hi): POC Maria");
    expect(dialog.textContent).toContain("3 homes, 3 residents (active only)");

    const homes = [...dialog.querySelectorAll("p.text-sm.font-semibold")].map(p => p.textContent);
    expect(homes).toEqual([
      "Legacy Lane Senior Living III (1)",
      "Villa Natomas Elderly Care (1)",
      "Vita Bella Elderly Care III (1)",
    ]);
  });

  it("the Homes by contact Copy button copies home, then resident — contact", async () => {
    const el = await mount();
    await click(byText(el, "Homes by contact"));
    await click(byText(el, "Copy"));

    expect(copied).toHaveLength(1);
    expect(copied[0]).toBe([
      "Legacy Lane Senior Living III (1)",
      "  Candy French — CEPS-6 (Last name Letters F-Hi): POC Maria",
      "",
      "Villa Natomas Elderly Care (1)",
      "  Cheryl Faacks — CEPS-6 (Last name Letters F-Hi): POC Maria",
      "",
      "Vita Bella Elderly Care III (1)",
      "  Donna Betzhold — CEPS-3 (Last name Letters A-B): POC Madeline",
    ].join("\n"));
  });
});
