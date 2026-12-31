// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const rpc = vi.fn();
vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: (...a) => rpc(...a) } }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
import ReturnedDepositDialog from "@/components/finance/ReturnedDepositDialog";

const candidates = {
  return_txn_id: "ret", llc_id: "LLC-1", amount: 300, already_recorded: false, is_debit: true,
  candidates: [{
    deposit_txn_id: "dep", transaction_date: "2026-12-01", amount: 800, description: "DEPOSIT", exact: false, days_before: 3,
    coding: [], payments: [
      { payment_id: "p1", resident_name: "Res One", amount: 500, invoice_number: "INV-1" },
      { payment_id: "p2", resident_name: "Res Two", amount: 300, invoice_number: "INV-2" },
    ],
  }],
};

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const flush = async () => { for (let i = 0; i < 10; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const byText = (re) => [...document.body.querySelectorAll("*")].find((el) => el.children.length === 0 && re.test(el.textContent || ""));
const button = (name) => [...document.body.querySelectorAll("button")].find((b) => b.textContent.trim() === name);

async function renderDialog() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.appendChild(host);
  await act(async () => { createRoot(host).render(
    <QueryClientProvider client={qc}>
      <ReturnedDepositDialog transaction={{ id: "ret", amount: -300, transaction_date: "2026-12-04", description: "DEPOSITED ITEM RETURNED", llc_id: "LLC-1" }}
        facilities={[{ id: "h1", llc_id: "LLC-1", name: "Home 1", home_number: 1 }]} onClose={() => {}} />
    </QueryClientProvider>,
  ); });
  await flush();
}

describe("ReturnedDepositDialog", () => {
  beforeEach(() => rpc.mockReset());
  it("lists the deposit, pre-ticks the payment of the returned amount, and previews as a dry run", async () => {
    rpc.mockImplementation((fn) => Promise.resolve(fn === "bank_returned_item_candidates"
      ? { data: candidates, error: null }
      : { data: { dry_run: true, amount: 300, deposit_amount: 800, payment_results: [], warnings: [] }, error: null }));
    await renderDialog();
    expect(byText(/2 payment\(s\) posted/)).toBeTruthy();
    const boxes = [...document.body.querySelectorAll('button[role="checkbox"]')];
    expect(boxes[0].getAttribute("data-state")).toBe("unchecked");
    expect(boxes[1].getAttribute("data-state")).toBe("checked");
    await act(async () => { button("Preview").click(); });
    await flush();
    expect(rpc).toHaveBeenCalledWith("bank_record_returned_item", expect.objectContaining({
      p_return_txn: "ret", p_deposit_txn: "dep", p_payment_ids: ["p2"], p_dry_run: true, p_facility_id: null,
    }));
    expect(button("Record returned deposit")).toBeTruthy();
  });

  it("lets a deposit whose payments were all voided by hand be recorded with no tick", async () => {
    const voided = { ...candidates, candidates: [{ ...candidates.candidates[0], amount: 300, exact: true,
      payments: [{ payment_id: "pv", resident_name: "Res V", amount: 300, invoice_number: "INV-V", voided: true }] }] };
    rpc.mockImplementation((fn) => Promise.resolve(fn === "bank_returned_item_candidates"
      ? { data: voided, error: null }
      : { data: { dry_run: true, amount: 300, deposit_amount: 300, payment_results: [], warnings: [] }, error: null }));
    await renderDialog();
    expect(byText(/already voided by hand/)).toBeTruthy();
    const preview = button("Preview");
    expect(preview.disabled).toBe(false);
    await act(async () => { preview.click(); });
    await flush();
    expect(rpc).toHaveBeenCalledWith("bank_record_returned_item", expect.objectContaining({ p_payment_ids: [], p_dry_run: true }));
  });
});
