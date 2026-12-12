// @vitest-environment jsdom
// BUILD 1, phone MAR "Record administration" sheet: a tap on the dark area no longer closes it; it has an X and Cancel; Discard? when
// something was entered; what was entered is kept on the phone and is back when the sheet is opened again.
// The Record button is hidden in phase 1 (MAR_LOG_BUTTONS_ENABLED false), so this test turns the switch on to reach the sheet.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.React = React;

const USER = "99999999-9999-4999-8999-999999999999";
vi.mock("@/lib/marPhase", () => ({ MAR_LOG_BUTTONS_ENABLED: true, OVERSEER_MAR_EDIT_ENABLED: false, canOverseerEditMar: () => false }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { id: USER, email: "x@x" }, actualFunctionalRole: "home_director" }) }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: () => {} }) }));
vi.mock("@/components/care/PharmacyCard", () => ({ default: () => null }));
vi.mock("@/api/base44Client", () => ({
  base44: { entities: {
    Medication: { filter: async () => [{ id: "m1", resident_id: "r1", medication_name: "Test med", dosage: "5 mg", frequency: "daily", route: "oral", status: "active" }] },
    MedicationLog: { filter: async () => [], create: async () => ({}) },
  } },
}));

import MobileMARTab from "@/components/mobile/residents/tabs/MARTab";
import { draftKey, loadDraft } from "@/lib/formDraft";

let root, host;
const wait = (ms) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
async function mount() {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => { root.render(<QueryClientProvider client={qc}><MobileMARTab resident={{ id: "r1" }} /></QueryClientProvider>); });
  await wait(60);
}
async function unmount() { if (root) await act(async () => { root.unmount(); }); if (host) host.remove(); root = host = null; document.body.innerHTML = ""; }
const byText = (t) => [...document.body.querySelectorAll("button")].find((b) => b.textContent.trim() === t);
async function click(el) { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); await wait(20); }
const sheetOpen = () => !!document.body.querySelector('[role="dialog"][aria-label="Log administration"]');
const promptOpen = () => !!document.body.querySelector('[role="alertdialog"]') && document.body.textContent.includes("Discard?");

beforeEach(() => { window.localStorage.clear(); });
afterEach(unmount);

describe("phone Record administration sheet", () => {
  it("a tap on the backdrop does nothing; X and Cancel close it; Discard? once Missed is chosen", async () => {
    await mount();
    await click(byText("Record administration"));
    expect(sheetOpen()).toBe(true);
    await click(document.querySelector('[data-testid="log-sheet-backdrop"]'));
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(sheetOpen()).toBe(true);

    await click(document.querySelector('button[aria-label="Close"]')); // nothing entered: the X closes at once
    expect(sheetOpen()).toBe(false);
    expect(promptOpen()).toBe(false);

    await click(byText("Record administration"));
    await click(byText("Missed"));
    await click(document.querySelector('input[placeholder="Reason missed"]'));
    await click(document.querySelector('[data-testid="log-sheet-backdrop"]'));
    expect(sheetOpen()).toBe(true);
    await click(byText("Cancel"));
    expect(promptOpen()).toBe(true);
    await click(byText("Keep editing"));
    expect(sheetOpen()).toBe(true);
    await click(document.querySelector('button[aria-label="Close"]'));
    expect(promptOpen()).toBe(true);
    await click(byText("Discard"));
    expect(sheetOpen()).toBe(false);
    expect(loadDraft(draftKey([USER, "mar-log-sheet", "m1"]))).toBeNull();
  });

  it("the reason typed is saved as it is typed and is back after a reload", async () => {
    await mount();
    await click(byText("Record administration"));
    await click(byText("Refused"));
    const input = document.querySelector('input[placeholder="Why was it refused?"]');
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    await act(async () => { set.call(input, "Said it upset her stomach"); input.dispatchEvent(new Event("input", { bubbles: true })); });
    await wait(500);
    expect(loadDraft(draftKey([USER, "mar-log-sheet", "m1"]))).toEqual({ status: "refused", notes: "Said it upset her stomach" });
    await unmount();
    await mount();
    await click(byText("Record administration"));
    expect(document.querySelector('input[placeholder="Why was it refused?"]').value).toBe("Said it upset her stomach");
  });
});
