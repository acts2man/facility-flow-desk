// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// What is REAL here: MARTab (Add and Edit dialogs, the row display), MedicationExtraFields, medicationFields.js and the shared
// date helper. What is mocked: the entity layer (base44.entities.*) and the login. No database, no network.
const h = vi.hoisted(() => ({
  rows: [],
  create: vi.fn(),
  update: vi.fn(),
}));

vi.mock("@/api/base44Client", () => ({
  base44: {
    entities: {
      Medication: {
        filter: vi.fn(async () => h.rows),
        create: (...a) => h.create(...a),
        update: (...a) => h.update(...a),
        delete: vi.fn(async () => ({})),
      },
      MedicationLog: { filter: vi.fn(async () => []), create: vi.fn(), delete: vi.fn() },
    },
  },
}));
vi.mock("@/lib/AuthContext", () => ({
  useAuth: () => ({ actualUser: { role: "admin" }, actualFunctionalRole: "app_manager" }),
}));

import MARTab from "@/components/care/MARTab";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const ALL_KEYS = [
  "prescription_number", "refills", "pharmacy", "date_filled", "expiration_date", "quantity", "control_custody",
  "administration_times", "instructions", "prn", "prn_indication",
];

let container;
let root;

async function flush() {
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

async function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root.render(<QueryClientProvider client={qc}><MARTab residentId="res-1" /></QueryClientProvider>); });
  await flush();
}

const dialog = () => document.querySelector('[role="dialog"]');
const buttonByText = (scope, text) => [...scope.querySelectorAll("button")].find((b) => b.textContent.trim() === text);

function fieldByLabel(scope, text) {
  const label = [...scope.querySelectorAll("label")].find((l) => l.textContent.trim().startsWith(text));
  if (!label) throw new Error(`no label starting with "${text}"`);
  if (label.htmlFor) return document.getElementById(label.htmlFor);
  return label.parentElement.querySelector("input,textarea");
}

async function type(el, value) {
  const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const click = (el) => act(async () => { el.click(); });

async function openAdd() {
  await click(buttonByText(container, "Add Medication"));
  await flush();
  expect(dialog()).toBeTruthy();
}

async function fillBase(d) {
  await type(fieldByLabel(d, "Medication Name"), "Metformin");
  await type(fieldByLabel(d, "Dosage"), "500mg");
  await type(fieldByLabel(d, "Frequency"), "Twice daily");
  await type(fieldByLabel(d, "Start Date"), "2026-12-01");
}

const FULL_ROW = {
  id: "med-full", resident_id: "res-1", medication_name: "Tramadol", dosage: "50mg", frequency: "Every 6 hrs", route: "oral",
  prescribing_physician: "Reyes", start_date: "2026-11-01", end_date: null, status: "active",
  prescription_number: "RX-555", refills: 2, pharmacy: "Corner Pharmacy", date_filled: "2026-11-01", expiration_date: "2027-11-01",
  quantity: "30 tablets", control_custody: "Locked box A", administration_times: ["08:00:00", "20:30:00"], instructions: "Give with food.",
  prn: true, prn_indication: "Breakthrough pain",
};
const OLD_ROW = {
  id: "med-old", resident_id: "res-1", medication_name: "Lisinopril", dosage: "10mg", frequency: "Daily", route: "oral",
  prescribing_physician: null, start_date: "2026-01-05", end_date: null, status: "active",
  prescription_number: null, refills: null, pharmacy: null, date_filled: null, expiration_date: null, quantity: null, control_custody: null,
  administration_times: null, instructions: null, prn: null, prn_indication: null,
};

beforeEach(() => {
  h.rows = [];
  h.create.mockReset().mockImplementation(async (p) => ({ id: "new", ...p }));
  h.update.mockReset().mockImplementation(async (id, p) => ({ id, ...p }));
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  document.body.innerHTML = "";
});

describe("Add Medication: the new fields reach Medication.create", () => {
  it("a form with every new field filled in sends all 11 columns, typed correctly", async () => {
    await mount();
    await openAdd();
    const d = dialog();
    await fillBase(d);
    await type(fieldByLabel(d, "Rx Number"), "RX-9001");
    await type(fieldByLabel(d, "Refills"), "3");
    await type(fieldByLabel(d, "Pharmacy"), "Main St Pharmacy");
    await type(fieldByLabel(d, "Quantity"), "60 tablets");
    await type(fieldByLabel(d, "Date Filled"), "2026-12-01");
    await type(fieldByLabel(d, "Expiration Date"), "2027-12-01");
    await type(fieldByLabel(d, "Control / Custody"), "Locked box B");
    await type(fieldByLabel(d, "Instructions"), "Take with water.");
    await click(buttonByText(d, "Add time"));
    await click(buttonByText(d, "Add time"));
    await type(d.querySelector('input[aria-label="Administration time 1"]'), "20:00");
    await type(d.querySelector('input[aria-label="Administration time 2"]'), "08:00");
    await click(d.querySelector('input[type="checkbox"]'));
    await type(fieldByLabel(d, "PRN Indication"), "Nausea");

    await click(buttonByText(d, "Add Medication"));
    await vi.waitFor(() => expect(h.create).toHaveBeenCalledTimes(1));
    const sent = h.create.mock.calls[0][0];
    expect(sent).toMatchObject({
      resident_id: "res-1", medication_name: "Metformin", dosage: "500mg", frequency: "Twice daily", route: "oral", start_date: "2026-12-01", end_date: null,
      prescription_number: "RX-9001", refills: 3, pharmacy: "Main St Pharmacy", quantity: "60 tablets", date_filled: "2026-12-01", expiration_date: "2027-12-01",
      control_custody: "Locked box B", instructions: "Take with water.", administration_times: ["08:00", "20:00"], prn: true, prn_indication: "Nausea",
    });
    expect(typeof sent.refills).toBe("number");
    for (const k of ALL_KEYS) expect(sent, k).toHaveProperty(k);
  });

  it("a form with only the old fields sends NONE of the 11 new keys (so the save does not depend on the migration)", async () => {
    await mount();
    await openAdd();
    const d = dialog();
    await fillBase(d);
    await click(buttonByText(d, "Add Medication"));
    await vi.waitFor(() => expect(h.create).toHaveBeenCalledTimes(1));
    const sent = h.create.mock.calls[0][0];
    expect(ALL_KEYS.filter((k) => k in sent)).toEqual([]);
    expect(sent).toMatchObject({ resident_id: "res-1", medication_name: "Metformin", dosage: "500mg", frequency: "Twice daily", route: "oral", start_date: "2026-12-01", end_date: null });
  });

  it("the PRN indication box appears only while PRN is ticked, and unticking clears what was typed", async () => {
    await mount();
    await openAdd();
    const d = dialog();
    await fillBase(d);
    expect([...d.querySelectorAll("label")].some((l) => l.textContent.includes("PRN Indication"))).toBe(false);
    await click(d.querySelector('input[type="checkbox"]'));
    await type(fieldByLabel(d, "PRN Indication"), "Pain");
    await click(d.querySelector('input[type="checkbox"]')); // untick
    expect([...d.querySelectorAll("label")].some((l) => l.textContent.includes("PRN Indication"))).toBe(false);
    await click(buttonByText(d, "Add Medication"));
    await vi.waitFor(() => expect(h.create).toHaveBeenCalledTimes(1));
    const sent = h.create.mock.calls[0][0];
    expect(sent).not.toHaveProperty("prn");
    expect(sent).not.toHaveProperty("prn_indication");
  });

  it("an invalid refills value shows a message and nothing is sent", async () => {
    await mount();
    await openAdd();
    const d = dialog();
    await fillBase(d);
    await type(fieldByLabel(d, "Refills"), "-1");
    expect(d.querySelector('[role="alert"]').textContent).toMatch(/Refills must be a whole number/);
    await click(buttonByText(d, "Add Medication"));
    await flush();
    expect(h.create).not.toHaveBeenCalled();
  });

  it("instructions over the cap show the count and send nothing", async () => {
    await mount();
    await openAdd();
    const d = dialog();
    await fillBase(d);
    await type(fieldByLabel(d, "Instructions"), "x".repeat(1001));
    expect(d.querySelector('[role="alert"]').textContent).toMatch(/at most 1000 characters/);
    await click(buttonByText(d, "Add Medication"));
    await flush();
    expect(h.create).not.toHaveBeenCalled();
  });
});

describe("Edit Medication: the new fields are pre-filled and saved explicitly", () => {
  async function openEdit(rowTitle = "Edit medication") {
    await mount();
    const editBtn = document.querySelector(`button[title="${rowTitle}"]`);
    expect(editBtn).toBeTruthy();
    await click(editBtn);
    await flush();
    expect(dialog()).toBeTruthy();
    return dialog();
  }

  it("pre-fills every new field from the row", async () => {
    h.rows = [FULL_ROW];
    const d = await openEdit();
    expect(fieldByLabel(d, "Rx Number").value).toBe("RX-555");
    expect(fieldByLabel(d, "Refills").value).toBe("2");
    expect(fieldByLabel(d, "Pharmacy").value).toBe("Corner Pharmacy");
    expect(fieldByLabel(d, "Date Filled").value).toBe("2026-11-01");
    expect(fieldByLabel(d, "Expiration Date").value).toBe("2027-11-01");
    expect(fieldByLabel(d, "Quantity").value).toBe("30 tablets");
    expect(fieldByLabel(d, "Control / Custody").value).toBe("Locked box A");
    expect(fieldByLabel(d, "Instructions").value).toBe("Give with food.");
    expect(d.querySelector('input[aria-label="Administration time 1"]').value).toBe("08:00");
    expect(d.querySelector('input[aria-label="Administration time 2"]').value).toBe("20:30");
    expect(d.querySelector('input[type="checkbox"]').checked).toBe(true);
    expect(fieldByLabel(d, "PRN Indication").value).toBe("Breakthrough pain");
  });

  it("saving a changed pharmacy and refill sends every new field the row already held (all 11 here), with the edits applied", async () => {
    h.rows = [FULL_ROW];
    const d = await openEdit();
    await type(fieldByLabel(d, "Pharmacy"), "New Pharmacy");
    await type(fieldByLabel(d, "Refills"), "1");
    await type(fieldByLabel(d, "Date Filled"), "2026-12-01"); // a refill overwrites the date
    await type(fieldByLabel(d, "Expiration Date"), "2027-12-01");
    await click(buttonByText(d, "Save Changes"));
    await vi.waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
    const [id, sent] = h.update.mock.calls[0];
    expect(id).toBe("med-full");
    expect(sent).toMatchObject({
      medication_name: "Tramadol", dosage: "50mg", frequency: "Every 6 hrs", route: "oral", status: "active", start_date: "2026-11-01", end_date: null,
      prescription_number: "RX-555", refills: 1, pharmacy: "New Pharmacy", date_filled: "2026-12-01", expiration_date: "2027-12-01",
      quantity: "30 tablets", control_custody: "Locked box A", administration_times: ["08:00", "20:30"], instructions: "Give with food.",
      prn: true, prn_indication: "Breakthrough pain",
    });
    for (const k of ALL_KEYS) expect(sent, k).toHaveProperty(k);
  });

  it("clearing a box really clears it (null), including the times and the PRN indication", async () => {
    h.rows = [FULL_ROW];
    const d = await openEdit();
    await type(fieldByLabel(d, "Pharmacy"), "");
    await type(fieldByLabel(d, "Refills"), "");
    await type(fieldByLabel(d, "Date Filled"), "");
    await type(fieldByLabel(d, "Instructions"), "");
    await click(d.querySelector('button[aria-label="Remove time 2"]'));
    await click(d.querySelector('button[aria-label="Remove time 1"]'));
    await click(d.querySelector('input[type="checkbox"]')); // PRN off
    await click(buttonByText(d, "Save Changes"));
    await vi.waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
    expect(h.update.mock.calls[0][1]).toMatchObject({
      pharmacy: null, refills: null, date_filled: null, instructions: null, administration_times: [], prn: false, prn_indication: null,
      prescription_number: "RX-555", expiration_date: "2027-11-01", quantity: "30 tablets", control_custody: "Locked box A",
    });
  });

  it("an OLD row (all NULL) opens blank, and an untouched save sends none of the new keys, so it stays NULL (unknown)", async () => {
    h.rows = [OLD_ROW];
    const d = await openEdit();
    expect(fieldByLabel(d, "Rx Number").value).toBe("");
    expect(fieldByLabel(d, "Refills").value).toBe("");
    expect(d.querySelector('input[type="checkbox"]').checked).toBe(false);
    expect(d.querySelectorAll('input[type="time"]')).toHaveLength(0);
    await click(buttonByText(d, "Save Changes"));
    await vi.waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
    const sent = h.update.mock.calls[0][1];
    expect(ALL_KEYS.filter((k) => k in sent)).toEqual([]);
    expect(sent).toMatchObject({ medication_name: "Lisinopril", dosage: "10mg", frequency: "Daily", route: "oral", status: "active", start_date: "2026-01-05", end_date: null });
  });

  it("an invalid value blocks the save", async () => {
    h.rows = [FULL_ROW];
    const d = await openEdit();
    await type(fieldByLabel(d, "Refills"), "2.5");
    await click(buttonByText(d, "Save Changes"));
    await flush();
    expect(h.update).not.toHaveBeenCalled();
  });
});

describe("the medication row display", () => {
  it("an expanded row lists the new fields that have a value", async () => {
    h.rows = [FULL_ROW];
    await mount();
    expect(document.querySelector('[data-testid="med-extra-details"]')).toBeNull(); // collapsed: not shown yet
    const chevron = [...container.querySelectorAll("button")].filter((b) => !b.title && !b.textContent.trim()).pop();
    await click(chevron);
    await flush();
    const text = document.querySelector('[data-testid="med-extra-details"]').textContent;
    for (const expected of ["Rx #:RX-555", "Refills:2", "Pharmacy:Corner Pharmacy", "Date filled:11/01/2026", "Expires:11/01/2027", "Quantity:30 tablets",
      "Control / custody:Locked box A", "Times:8:00 AM, 8:30 PM", "PRN:As needed: Breakthrough pain", "Instructions:Give with food."]) {
      expect(text, expected).toContain(expected);
    }
  });

  it("an old row shows no extra block at all (its display is as before)", async () => {
    h.rows = [OLD_ROW];
    await mount();
    const chevron = [...container.querySelectorAll("button")].filter((b) => !b.title && !b.textContent.trim()).pop();
    await click(chevron);
    await flush();
    expect(document.querySelector('[data-testid="med-extra-details"]')).toBeNull();
    expect(container.textContent).toContain("No administration logs yet.");
  });
});

// DEPLOY ORDER. The website can go live before the migration is applied (CLAUDE.md section 11), and PostgREST rejects a whole write
// that names a column that does not exist ("Could not find the 'x' column of 'medication' in the schema cache"; see the notes in
// src/api/supabaseEntities.js). These tests stand in for that database: any write that names one of the 11 columns is refused.
describe("before the migration is applied (the 11 columns do not exist yet)", () => {
  const NO_COLUMN_ROW = {
    id: "med-pre", resident_id: "res-1", medication_name: "Lisinopril", dosage: "10mg", frequency: "Daily", route: "oral",
    prescribing_physician: null, start_date: "2026-01-05", end_date: null, status: "active", // a read BEFORE the migration: no new keys at all
  };
  const refuseUnknownColumns = (kind) => async (...args) => {
    const payload = args[args.length - 1];
    const bad = ALL_KEYS.find((k) => k in payload);
    if (bad) throw new Error(`Could not find the '${bad}' column of 'medication' in the schema cache`);
    return kind === "create" ? { id: "new", ...payload } : { id: args[0], ...payload };
  };
  beforeEach(() => {
    h.create.mockReset().mockImplementation(refuseUnknownColumns("create"));
    h.update.mockReset().mockImplementation(refuseUnknownColumns("update"));
  });

  it("Add Medication with only the old fields still saves, and the dialog closes", async () => {
    await mount();
    await openAdd();
    const d = dialog();
    await fillBase(d);
    await click(buttonByText(d, "Add Medication"));
    await vi.waitFor(() => expect(h.create).toHaveBeenCalledTimes(1));
    await flush();
    expect(h.create).toHaveReturned();
    expect(dialog()).toBeNull(); // onSuccess closed it: the save was accepted
  });

  it("Edit on a row with no new columns still saves a changed dose, and the dialog closes", async () => {
    h.rows = [NO_COLUMN_ROW];
    await mount();
    await click(document.querySelector('button[title="Edit medication"]'));
    await flush();
    const d = dialog();
    await type(fieldByLabel(d, "Dosage"), "20mg");
    await click(buttonByText(d, "Save Changes"));
    await vi.waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
    await flush();
    const [id, sent] = h.update.mock.calls[0];
    expect(id).toBe("med-pre");
    expect(sent).toMatchObject({ dosage: "20mg" });
    expect(ALL_KEYS.filter((k) => k in sent)).toEqual([]);
    expect(dialog()).toBeNull();
  });

  it("Edit on a row read after the migration (the keys exist, all NULL) also names none of the columns", async () => {
    h.rows = [OLD_ROW];
    await mount();
    await click(document.querySelector('button[title="Edit medication"]'));
    await flush();
    const d = dialog();
    await type(fieldByLabel(d, "Frequency"), "Twice daily");
    await click(buttonByText(d, "Save Changes"));
    await vi.waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
    expect(ALL_KEYS.filter((k) => k in h.update.mock.calls[0][1])).toEqual([]);
  });

  it("typing a value into a new field before the migration is refused by the database, the dialog stays open, and nothing else is sent", async () => {
    await mount();
    await openAdd();
    const d = dialog();
    await fillBase(d);
    await type(fieldByLabel(d, "Pharmacy"), "Corner Pharmacy");
    await click(buttonByText(d, "Add Medication"));
    await vi.waitFor(() => expect(h.create).toHaveBeenCalledTimes(1));
    await flush();
    expect(h.create.mock.calls[0][0]).toMatchObject({ pharmacy: "Corner Pharmacy" });
    expect(h.create.mock.calls[0][0]).not.toHaveProperty("refills"); // only the typed field, not all 11
    expect(dialog()).not.toBeNull(); // the user still has their entry on screen
  });

  it("the stand-in itself refuses any write that names a new column and accepts one that names none (so the tests above are not vacuous)", async () => {
    await expect(refuseUnknownColumns("create")({ medication_name: "x", refills: null })).rejects.toThrow(/schema cache/);
    await expect(refuseUnknownColumns("update")("id", { dosage: "1mg" })).resolves.toMatchObject({ dosage: "1mg" });
  });
});
