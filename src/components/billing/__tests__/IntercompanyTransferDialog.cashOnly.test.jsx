// @vitest-environment jsdom
//
// IntercompanyTransferDialog, EDIT mode on an IN-TRANSIT row (cash-only conversion).
// Rendered for real in jsdom (no testing-library in this repo: react-dom + act).
//
// What it pins (PR #1145 review, fix 3):
//   * only the bank accounts and the note can change - amount, expected-by,
//     reference, payment method and category are disabled;
//   * a row that has an invoice shows a warning NAMING that invoice number and saying
//     it will be detached and its collections hold released;
//   * Save stays disabled until the person ticks "I understand";
//   * the service call carries cash_only, the stored resident, and no invoice.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";

const h = vi.hoisted(() => ({ updateCalls: [], invoiceRows: [] }));

vi.mock("@/api/base44Client", () => {
  const rows = (v) => async () => v;
  return {
    base44: {
      auth: { me: async () => ({ id: "u1", email: "om@example.test" }) },
      entities: {
        LLC: { list: rows([{ llc_id: "LLC-0001", name: "Alpha LLC", status: "active" }, { llc_id: "LLC-0002", name: "Beta LLC", status: "active" }]) },
        BankAccount: {
          filter: rows([
            { id: "bank-f", llc_id: "LLC-0001", account_name: "Alpha Operating", last_four: "1111", active: true },
            { id: "bank-t", llc_id: "LLC-0002", account_name: "Beta Operating", last_four: "2222", active: true },
          ]),
          list: rows([]),
        },
        IntercompanyReason: { list: rows([{ id: "r1", label: "Paid into wrong bank account", active: true, sort_order: 1 }]), create: rows({}) },
        Resident: { list: rows([{ id: "res-1", first_name: "Ada", last_name: "Lovelace" }]) },
        Facility: { list: rows([]) },
        AccountingInvoice: { filter: async (q) => (q?.id ? h.invoiceRows.filter((i) => i.id === q.id) : []) },
      },
    },
  };
});
vi.mock("@/lib/intercompanyTransfer", () => ({
  createIntercompanyTransfer: vi.fn(),
  updateIntercompanyTransfer: vi.fn(async (args) => { h.updateCalls.push(args); return { ok: true, ict: {} }; }),
}));

import IntercompanyTransferDialog from "@/components/billing/IntercompanyTransferDialog";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver = globalThis.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} };
window.matchMedia = window.matchMedia || (() => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
Element.prototype.scrollIntoView = Element.prototype.scrollIntoView || (() => {});
Element.prototype.hasPointerCapture = Element.prototype.hasPointerCapture || (() => false);

const flush = async () => { for (let i = 0; i < 8; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const text = () => document.body.textContent || "";
const button = (label) => [...document.body.querySelectorAll("button")].find((b) => b.textContent.trim() === label);

const IN_TRANSIT = {
  id: "t1", status: "in_transit", from_llc_id: "LLC-0001", to_llc_id: "LLC-0002", resident_id: "res-1", invoice_id: "inv1",
  amount: 250, expected_by: "2026-12-01", reference: "ICT ref", reason: "Invoices were paid by check", reason_id: "r1",
  from_bank_account_id: "bank-f", to_bank_account_id: "bank-t", payment_method: "intercompany", settlement_type: "apply_to_invoice",
  transfer_started_date: "2026-11-10",
};

let root; let host;
async function open(editTarget) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={qc}>
        <IntercompanyTransferDialog open onOpenChange={() => {}} editTarget={editTarget} />
      </QueryClientProvider>
    );
  });
  await flush();
}

beforeEach(() => {
  h.updateCalls.length = 0;
  h.invoiceRows = [{ id: "inv1", number: "LLC02-INV-2026-0042", balance: 250, status: "open", llc_id: "LLC-0002", resident_id: "res-1" }];
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  host?.remove();
  document.body.innerHTML = "";
});

describe("in-transit edit: cash-only conversion form", () => {
  it("locks every field except the bank accounts and the note", async () => {
    await open(IN_TRANSIT);
    const dlg = document.body;
    expect(dlg.querySelector('input[type="number"]').disabled).toBe(true);       // amount
    expect(dlg.querySelector('input[type="date"]').disabled).toBe(true);         // expected by
    expect(dlg.querySelector('input[placeholder="intercompany"]').disabled).toBe(true);   // payment method
    expect(dlg.querySelector('input[placeholder="ICT INV-… LastName"]').disabled).toBe(true); // reference
    expect(dlg.querySelector('input[placeholder="Note (required)"]').disabled).toBe(false);  // the note stays editable
    const cash = dlg.querySelector('input[type="checkbox"]');                   // "Cash transfer only" choice
    expect(cash.checked).toBe(true);
    expect(cash.disabled).toBe(true);
    expect(text()).toMatch(/Only the bank accounts and the note can change/);
  });

  it("an invoice-linked row shows a warning NAMING the invoice, and Save waits for the tick", async () => {
    await open(IN_TRANSIT);
    expect(text()).toContain("This transfer is linked to invoice #LLC02-INV-2026-0042");
    expect(text()).toMatch(/detach invoice #LLC02-INV-2026-0042/);
    expect(text()).toMatch(/release its collections hold/);

    const save = button("Save Changes");
    expect(save.disabled).toBe(true);                                            // not until confirmed
    const tick = [...document.body.querySelectorAll('input[type="checkbox"]')].find((c) => !c.disabled);
    await act(async () => { tick.click(); });
    expect(button("Save Changes").disabled).toBe(false);
    await act(async () => { tick.click(); });                                    // un-tick -> blocked again
    expect(button("Save Changes").disabled).toBe(true);
  });

  it("Save sends cash_only with the STORED resident and no invoice", async () => {
    await open(IN_TRANSIT);
    const tick = [...document.body.querySelectorAll('input[type="checkbox"]')].find((c) => !c.disabled);
    await act(async () => { tick.click(); });
    await act(async () => { button("Save Changes").click(); });
    await flush();
    expect(h.updateCalls).toHaveLength(1);
    expect(h.updateCalls[0]).toMatchObject({ settlementType: "cash_only", invoice: null, residentId: "res-1", amount: 250, fromLlcId: "LLC-0001", toLlcId: "LLC-0002" });
  });

  it("a legacy row with NO invoice shows no warning and needs no tick", async () => {
    await open({ ...IN_TRANSIT, invoice_id: null });
    expect(text()).not.toMatch(/This transfer is linked to invoice/);
    expect(button("Save Changes").disabled).toBe(false);
  });

  it("the Save is blocked while the note is blank (service + DB CHECK say the same)", async () => {
    await open({ ...IN_TRANSIT, invoice_id: null, reason: "" });
    expect(button("Save Changes").disabled).toBe(true);
  });

  it("an already-cash-only row (no invoice) shows no detach warning", async () => {
    await open({ ...IN_TRANSIT, invoice_id: null, settlement_type: "cash_only" });
    expect(text()).not.toMatch(/detach/);
  });
});
