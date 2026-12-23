// @vitest-environment jsdom
// BUILD 1 (owner, 2026-12-12): a dialog or sheet that holds typed text does not close on a tap outside it or on Escape (tablets count as
// desktop). It closes only with its X or Cancel; if text was typed it asks "Discard?". What was typed is kept on the device as it is typed
// and comes back when the box is opened again.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.React = React; // MobileBottomSheet.jsx has no React import

const USER = "99999999-9999-4999-8999-999999999999";
vi.mock("@/lib/AuthContext", () => ({
  useAuth: () => ({ user: { id: USER, email: "x@x" }, actualUser: { id: USER, role: "user" }, actualFunctionalRole: "home_director" }),
}));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: () => {} }) }));
vi.mock("@/api/base44Client", () => ({
  base44: { entities: {
    Medication: { filter: async () => [{ id: "m1", resident_id: "r1", medication_name: "Test med", dosage: "5 mg", frequency: "daily", route: "oral", status: "active", start_date: "2026-01-01" }],
                  create: async () => ({}), update: async () => ({}), delete: async () => ({}) },
    MedicationLog: { filter: async () => [], create: async () => ({}), delete: async () => ({}) },
  } },
}));
vi.mock("@/components/care/PharmacyCard", () => ({ default: () => null }));
vi.mock("@/lib/overseerMaintenanceApi", () => ({
  listRepairs: async () => ({ ok: true, repairs: [{ task_id: "t1", home_number: "12", home_name: "Oak", item_label: "Leaky tap", due_date: "2026-12-04", photo_count: 0 }] }),
  getClosePhotoSetting: async () => ({ ok: true, setting: "optional" }),
  markOnIt: async () => ({ ok: true }), takeOver: async () => ({ ok: true }),
  closeRepair: async () => ({ ok: true }), uploadClosingPhoto: async () => ({ ok: true, path: "x" }),
  listMembers: async () => ({ ok: true, members: [] }), reassignRepair: async () => ({ ok: true }), askQuestion: async () => ({ ok: true }),
  listVendors: async () => ({ ok: true, vendors: [{ id: "v1", name: "Cesar Salas", specialty: "Appliances" }] }),
  signPhotoPaths: async () => ({}), signAttachmentUrls: async () => ({}), requestRoute: async () => ({ ok: true }), setFixedBy: async () => ({ ok: true }), vendorQueue: async () => ({ ok: true, vendors: [] }),
  listWorkOrders: async () => ({ ok: true, orders: [] }), vendorJobs: async () => ({ ok: true, jobs: [] }),
  recordWorkOrder: async () => ({ ok: true }), recordVendorBill: async () => ({ ok: true }),
}));

import MARTab from "@/components/care/MARTab";
import RepairQueue from "@/components/overseer/RepairQueue";
import { BLOCK_OUTSIDE_CLOSE } from "@/components/common/DiscardGuard";
import { draftKey, loadDraft } from "@/lib/formDraft";

function setWidth(px) {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: px });
  window.matchMedia = (q) => ({ matches: px < 768, media: q, addEventListener() {}, removeEventListener() {} });
}
let root, host;
const wait = (ms) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
async function mount(el) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => { root.render(<QueryClientProvider client={qc}>{el}</QueryClientProvider>); });
  await wait(60);
}
async function unmount() { if (root) await act(async () => { root.unmount(); }); if (host) host.remove(); root = host = null; document.body.innerHTML = ""; }
const byText = (t, scope = document.body) => [...scope.querySelectorAll("button")].find((b) => b.textContent.trim() === t);
async function click(el) { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); await wait(20); }
async function type(el, value) {
  const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const set = Object.getOwnPropertyDescriptor(proto, "value").set;
  await act(async () => { set.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); });
}
async function pressEscape() { await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); }); await wait(20); }
async function tapOutside() {
  await act(async () => {
    document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await wait(20);
}
const dialogOpen = (title) => [...document.body.querySelectorAll('[role="dialog"]')].some((d) => d.textContent.includes(title));
const promptOpen = () => !!document.body.querySelector('[role="alertdialog"]') && document.body.textContent.includes("Discard?");

beforeEach(() => { window.localStorage.clear(); });
afterEach(async () => { await unmount(); });

describe("the shared helper", () => {
  it("blocks outside taps and Escape", () => {
    for (const k of ["onPointerDownOutside", "onInteractOutside", "onEscapeKeyDown"]) {
      const e = { preventDefault: vi.fn() };
      BLOCK_OUTSIDE_CLOSE[k](e);
      expect(e.preventDefault).toHaveBeenCalledTimes(1);
    }
  });
});

describe.each([[375, "phone"], [820, "tablet"], [1280, "desktop"]])("RepairQueue Close box at %i px (%s)", (px) => {
  it("ignores Escape and a tap outside, asks Discard? when text was typed, keeps the text on Keep editing, closes on Discard", async () => {
    setWidth(px);
    await mount(<RepairQueue canAct />);
    await click(byText("Close"));
    expect(dialogOpen("Close this repair")).toBe(true);
    await wait(30); // Radix registers its outside-tap listener one tick after opening
    await pressEscape();
    expect(dialogOpen("Close this repair")).toBe(true);
    await tapOutside();
    expect(dialogOpen("Close this repair")).toBe(true);

    // nothing typed: Cancel closes at once, with no question
    await click(byText("Cancel"));
    expect(promptOpen()).toBe(false);
    expect(dialogOpen("Close this repair")).toBe(false);

    await click(byText("Close"));
    await wait(30);
    await type(document.getElementById("repair-note"), "Replaced the washer");
    await pressEscape();
    await tapOutside();
    expect(dialogOpen("Close this repair")).toBe(true);
    expect(document.getElementById("repair-note").value).toBe("Replaced the washer");
    await click(byText("Cancel"));
    expect(promptOpen()).toBe(true);
    await click(byText("Keep editing"));
    expect(dialogOpen("Close this repair")).toBe(true);
    expect(document.getElementById("repair-note").value).toBe("Replaced the washer");
    await click(byText("Cancel"));
    await click(byText("Discard"));
    expect(dialogOpen("Close this repair")).toBe(false);
    expect(loadDraft(draftKey([USER, "repair-close", "t1"]))).toBeNull(); // Discard throws the draft away too
  });

  it("what was typed is saved as it is typed and is back after the box is closed by a reload and opened again", async () => {
    setWidth(px);
    await mount(<RepairQueue canAct />);
    await click(byText("Close"));
    await wait(30);
    await type(document.getElementById("repair-note"), "Half written note");
    await wait(500); // the draft is written a moment after the last keystroke
    expect(loadDraft(draftKey([USER, "repair-close", "t1"]))).toEqual({ text: "Half written note" });
    await unmount(); // the page is reloaded / the phone swaps apps
    await mount(<RepairQueue canAct />);
    await click(byText("Close"));
    await wait(30);
    expect(document.getElementById("repair-note").value).toBe("Half written note");
  });
});

describe("desktop MAR: Add Medication", () => {
  it("ignores Escape and an outside tap; Discard? only once something is typed; the text comes back after a reload", async () => {
    setWidth(1024); // a tablet is desktop here
    await mount(<MARTab residentId="r1" />);
    await click(byText("Add Medication"));
    expect(dialogOpen("Add Medication")).toBe(true);
    await wait(30);
    await pressEscape();
    await tapOutside();
    expect(dialogOpen("Add Medication")).toBe(true);
    await click(byText("Cancel"));
    expect(dialogOpen("Add Medication")).toBe(false); // nothing typed, so no question

    await click(byText("Add Medication"));
    await wait(30);
    const name = [...document.body.querySelectorAll('[role="dialog"] input')][0];
    await type(name, "Metformin");
    await pressEscape();
    expect(dialogOpen("Add Medication")).toBe(true);
    await click(byText("Cancel"));
    expect(promptOpen()).toBe(true);
    await click(byText("Keep editing"));
    expect([...document.body.querySelectorAll('[role="dialog"] input')][0].value).toBe("Metformin");
    await wait(500);
    await unmount();

    await mount(<MARTab residentId="r1" />);
    await click(byText("Add Medication"));
    await wait(30);
    expect([...document.body.querySelectorAll('[role="dialog"] input')][0].value).toBe("Metformin");
    await click(byText("Cancel"));
    await click(byText("Discard"));
    expect(dialogOpen("Add Medication")).toBe(false);
    expect(loadDraft(draftKey([USER, "mar-add-med", "r1"]))).toBeNull();
  });
});

describe("desktop MAR: Edit Medication", () => {
  it("is guarded the same way and opens on the saved medication when nothing was typed", async () => {
    setWidth(1280);
    await mount(<MARTab residentId="r1" />);
    await click(document.body.querySelector('button[title="Edit medication"]'));
    expect(dialogOpen("Edit Medication")).toBe(true);
    await wait(30);
    const name = [...document.body.querySelectorAll('[role="dialog"] input')][0];
    expect(name.value).toBe("Test med");
    await pressEscape();
    await tapOutside();
    expect(dialogOpen("Edit Medication")).toBe(true);
    await type(name, "Test med XR");
    await click(byText("Cancel"));
    expect(promptOpen()).toBe(true);
    await click(byText("Discard"));
    expect(dialogOpen("Edit Medication")).toBe(false);
    await click(document.body.querySelector('button[title="Edit medication"]'));
    await wait(30);
    expect([...document.body.querySelectorAll('[role="dialog"] input')][0].value).toBe("Test med"); // the discard did not leave the edit behind
  });
});
