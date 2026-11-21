// @vitest-environment jsdom
// Billing Contacts Directory: the optional Notes field (billing_contact.notes).
import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const NOTE = "Private Pay Portion Paid By Payee Service - CEPS";
const contacts = [
  { id: "c1", name: "CEPS-6 (Last name Letters F-Hi): POC Maria", type: "payee_service", email: "m@ceps.org", phone: "", status: "active", notes: NOTE },
  { id: "c2", name: "No Notes Person", type: "family", email: "n@x.com", phone: "", status: "active", notes: null },
];
const update = vi.fn(async () => ({}));
vi.mock("@/api/base44Client", () => ({
  base44: { entities: { BillingContact: { list: async () => contacts, update: (...a) => update(...a), create: vi.fn(), delete: vi.fn() } } },
}));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast() {} }) }));
vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }) => (open ? <div data-dialog>{children}</div> : null),
  DialogContent: ({ children }) => <div>{children}</div>,
  DialogHeader: ({ children }) => <div>{children}</div>,
  DialogTitle: ({ children }) => <h2>{children}</h2>,
  DialogFooter: ({ children }) => <div>{children}</div>,
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let Page;
beforeEach(async () => {
  update.mockClear();
  document.body.innerHTML = "";
  ({ default: Page } = await import("@/pages/BillingContactDirectory"));
});

async function mount() {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => {
    root.render(<QueryClientProvider client={new QueryClient()}><Page /></QueryClientProvider>);
  });
  await act(async () => { await new Promise(r => setTimeout(r, 20)); });
  return el;
}
const cards = (el) => [...el.querySelectorAll(".grid > div")];
// The cards grew a "Residents (N)" toggle, so the edit button is no longer the
// first button in a card — select it by its label instead of by position.
const editButton = (el, name) => el.querySelector(`button[aria-label="Edit ${name}"]`);

describe("billing contact notes", () => {
  it("shows notes on the card, nothing when blank", async () => {
    const el = await mount();
    const [ceps, blank] = cards(el);
    expect(ceps.textContent).toContain(NOTE);
    expect(ceps.querySelector("p.text-xs.text-gray-500")).not.toBeNull();
    expect(blank.querySelector("p.text-xs.text-gray-500")).toBeNull();
    expect(blank.textContent).not.toContain("Show more");
  });

  it("edit window is prefilled and saving keeps the notes", async () => {
    const el = await mount();
    const editBtn = editButton(el, contacts[0].name);
    await act(async () => { editBtn.click(); });
    const ta = el.querySelector("textarea");
    expect(ta.value).toBe(NOTE);
    const save = [...el.querySelectorAll("button")].find(b => b.textContent === "Save");
    await act(async () => { save.click(); });
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][0]).toBe("c1");
    expect(update.mock.calls[0][1].notes).toBe(NOTE);
  });

  it("blank notes save as null", async () => {
    const el = await mount();
    await act(async () => { editButton(el, contacts[1].name).click(); });
    expect(el.querySelector("textarea").value).toBe("");
    const save = [...el.querySelectorAll("button")].find(b => b.textContent === "Save");
    await act(async () => { save.click(); });
    expect(update.mock.calls[0][1].notes).toBeNull();
  });
});
