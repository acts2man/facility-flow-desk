import { describe, it, expect, vi, beforeEach } from "vitest";

// Confirm on a transfer whose invoice is already paid in full: the normal
// Confirm refuses (no second payment), and "Record arrival only" confirms the
// transfer with no payment row and no invoice write.

const state = { ict: null, invoice: null, payments: [], ictUpdates: [], invoiceUpdates: [], applied: 0, audits: [] };

vi.mock("@/api/base44Client", () => ({
  base44: {
    entities: {
      IntercompanyTransfer: {
        filter: async () => [state.ict],
        update: async (id, patch) => { state.ictUpdates.push(patch); return { ...state.ict, ...patch }; },
      },
      AccountingInvoice: {
        filter: async () => [state.invoice],
        update: async (id, patch) => { state.invoiceUpdates.push(patch); return {}; },
      },
      AccountingPayment: {
        create: async (row) => { state.payments.push(row); return { id: "p1", ...row }; },
      },
    },
  },
}));
vi.mock("@/lib/supabaseClient", () => ({ supabase: {} }));
vi.mock("@/lib/autoApplyFunds", () => ({
  applyPaymentsToInvoice: async () => { state.applied += 1; return { newBalance: 0 }; },
}));
vi.mock("@/lib/billingAudit", () => ({
  logBillingAudit: async (row) => { state.audits.push(row); },
  displayActor: () => "Tester",
  resolveCurrentActor: async () => ({ email: "t@example.com" }),
}));
vi.mock("@/lib/syncCollectionBalanceFromInvoices", () => ({ syncCollectionBalanceFromInvoices: async () => {} }));

const { confirmIntercompanyTransfer } = await import("@/lib/intercompanyTransfer");

function reset(balance) {
  state.ict = { id: "t1", status: "in_transit", amount: 5000, invoice_id: "i1", from_llc_id: "LLC-0009", to_llc_id: "LLC-0001", reference: "ref" };
  state.invoice = { id: "i1", number: "INV-1", balance, total: 5282 };
  state.payments = []; state.ictUpdates = []; state.invoiceUpdates = []; state.applied = 0; state.audits = [];
}

describe("confirm when the invoice is already paid", () => {
  beforeEach(() => reset("0.00"));

  it("normal confirm refuses and posts nothing", async () => {
    await expect(confirmIntercompanyTransfer({ ict: { id: "t1" } })).rejects.toThrow(/Cannot confirm/);
    expect(state.payments).toHaveLength(0);
    expect(state.ictUpdates).toHaveLength(0);
  });

  it("record arrival only confirms with no payment and no invoice write", async () => {
    const res = await confirmIntercompanyTransfer({ ict: { id: "t1" }, cashOnlyAlreadyPaid: true });
    expect(res.cashOnly).toBe(true);
    expect(res.alreadyPaidInvoice).toBe("INV-1");
    expect(state.payments).toHaveLength(0);
    expect(state.applied).toBe(0);
    expect(state.invoiceUpdates).toHaveLength(0);
    expect(state.ictUpdates).toHaveLength(1);
    expect(state.ictUpdates[0].status).toBe("confirmed");
    expect(state.ictUpdates[0].confirmed_payment_id).toBeUndefined();
    expect(state.audits[0].notes).toMatch(/already paid in full/);
  });

  it("record arrival only refuses while the invoice still owes money", async () => {
    reset("282.00");
    await expect(confirmIntercompanyTransfer({ ict: { id: "t1" }, cashOnlyAlreadyPaid: true })).rejects.toThrow(/still owes/);
    expect(state.payments).toHaveLength(0);
    expect(state.ictUpdates).toHaveLength(0);
  });
});
