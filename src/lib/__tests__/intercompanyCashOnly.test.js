// Intercompany transfer "cash transfer only": the service rules, the audit-first
// confirm order, the in_transit conversion exception, and the migration's pins.
// The database half (the two CHECKs) is proven by
// supabase/tests/intercompany_cash_only/01_rollback_test.sql.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

// ── In-memory fake of the entity layer ──────────────────────────────────────
const h = vi.hoisted(() => ({
  ict: {}, invoices: {}, audits: [], payments: [], invoiceWrites: [], auditFails: false,
  apply: vi.fn(), syncCollections: vi.fn(),
}));

vi.mock("@/api/base44Client", () => {
  const byId = (store) => async ({ id }) => (store[id] ? [{ ...store[id] }] : []);
  return {
    base44: {
      auth: { me: async () => ({ id: "11111111-2222-3333-4444-555555555555", email: "om@example.test", first_name: "Olive", last_name: "Manager" }) },
      entities: {
        User: { filter: async () => [{ first_name: "Olive", last_name: "Manager" }] },
        IntercompanyTransfer: {
          filter: byId(h.ict),
          create: async (row) => { const r = { id: `ict-${Object.keys(h.ict).length + 1}`, ...row }; h.ict[r.id] = r; return { ...r }; },
          update: async (id, patch) => { h.ict[id] = { ...h.ict[id], ...patch }; return { ...h.ict[id] }; },
        },
        AccountingInvoice: {
          filter: byId(h.invoices),
          update: async (id, patch) => { h.invoiceWrites.push({ id, patch }); h.invoices[id] = { ...h.invoices[id], ...patch }; return h.invoices[id]; },
        },
        AccountingPayment: { create: async (row) => { const r = { id: `pay-${h.payments.length + 1}`, ...row }; h.payments.push(r); return r; } },
        BillingAuditLog: {
          create: async (row) => {
            if (h.auditFails) throw new Error("audit insert rejected");
            h.audits.push(row);
            return row;
          },
        },
      },
    },
  };
});
vi.mock("@/lib/autoApplyFunds", () => ({ applyPaymentsToInvoice: (...a) => h.apply(...a) }));
vi.mock("@/lib/syncCollectionBalanceFromInvoices", () => ({ syncCollectionBalanceFromInvoices: (...a) => h.syncCollections(...a) }));

import {
  createIntercompanyTransfer, updateIntercompanyTransfer, confirmIntercompanyTransfer,
  cancelIntercompanyTransfer, markIntercompanyTransferInTransit,
} from "@/lib/intercompanyTransfer";
import {
  SETTLEMENT_TYPES, isCashOnly, hasNoInvoice, settlementLabel, cashOnlyProblems,
} from "@/lib/intercompanyTransferSettlement";
import { logBillingAudit, resetAuditIdentityCache } from "@/lib/billingAudit";

const BANKS = { fromBankAccountId: "bank-from", toBankAccountId: "bank-to" };
const CASH = { fromLlcId: "LLC-0001", toLlcId: "LLC-0002", amount: 250, reason: "Invoices 1041-1043 were already paid by check", reasonId: "r1", expectedBy: "2026-12-01", reference: "ICT cash", ...BANKS };

const seedTransfer = (over = {}) => {
  const row = {
    id: "t1", status: "pending", from_llc_id: "LLC-0001", to_llc_id: "LLC-0002", resident_id: null, invoice_id: null,
    amount: 250, reference: "ICT cash", reason: "Already paid", reason_id: "r1",
    from_bank_account_id: "bank-from", to_bank_account_id: "bank-to", settlement_type: "cash_only",
    confirmed_payment_id: null, payment_method: "intercompany", ...over,
  };
  h.ict[row.id] = row;
  return row;
};
const invoice = (over = {}) => ({ id: "inv1", number: "LLC02-INV-2026-0001", balance: 300, status: "open", facility_id: "f1", customer_id: "c1", payer_alias_id: "p1", ...over });

beforeEach(() => {
  for (const k of Object.keys(h.ict)) delete h.ict[k];
  for (const k of Object.keys(h.invoices)) delete h.invoices[k];
  h.audits.length = 0; h.payments.length = 0; h.invoiceWrites.length = 0; h.auditFails = false;
  h.apply.mockReset().mockResolvedValue({ newBalance: 0 });
  h.syncCollections.mockReset().mockResolvedValue(undefined);
  resetAuditIdentityCache();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("settlement helpers", () => {
  it("isCashOnly is true only for 'cash_only'", () => {
    expect(isCashOnly({ settlement_type: "cash_only" })).toBe(true);
    for (const v of ["apply_to_invoice", null, undefined, ""]) expect(isCashOnly({ settlement_type: v })).toBe(false);
    expect(isCashOnly(null)).toBe(false);
  });
  it("hasNoInvoice covers cash-only AND legacy null-invoice rows", () => {
    expect(hasNoInvoice({ invoice_id: null })).toBe(true);
    expect(hasNoInvoice({ invoice_id: "x" })).toBe(false);
  });
  it("labels the three shapes", () => {
    expect(settlementLabel({ settlement_type: "cash_only", invoice_id: null })).toBe("Cash only");
    expect(settlementLabel({ invoice_id: null })).toBe("No invoice (legacy)");
    expect(settlementLabel({ invoice_id: "x" })).toBe("Applied to invoice");
  });
  it("cashOnlyProblems requires both banks, a non-blank note, an amount, different LLCs, and no invoice", () => {
    const ok = { toLlcId: "B", fromLlcId: "A", fromBankAccountId: "f", toBankAccountId: "t", note: "n", amount: 1 };
    expect(cashOnlyProblems(ok)).toEqual([]);
    expect(cashOnlyProblems({ ...ok, fromBankAccountId: "" })).toHaveLength(1);
    expect(cashOnlyProblems({ ...ok, toBankAccountId: null })).toHaveLength(1);
    expect(cashOnlyProblems({ ...ok, note: "   " })).toHaveLength(1);
    expect(cashOnlyProblems({ ...ok, note: undefined })).toHaveLength(1);
    expect(cashOnlyProblems({ ...ok, amount: 0 })).toHaveLength(1);
    expect(cashOnlyProblems({ ...ok, toLlcId: "A" })).toHaveLength(1);
    expect(cashOnlyProblems({ ...ok, invoiceId: "inv1" })).toHaveLength(1);
  });
});

describe("create", () => {
  it("cash-only: invoice_id null, settlement_type cash_only, NO invoice read/write, one audit row", async () => {
    const { ict } = await createIntercompanyTransfer({ ...CASH, invoice: null, settlementType: "cash_only" });
    expect(ict.invoice_id).toBeNull();
    expect(ict.settlement_type).toBe("cash_only");
    expect(ict.status).toBe("pending");
    expect(h.invoiceWrites).toEqual([]);
    expect(h.payments).toEqual([]);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({ action: "intercompany_transfer_created", entity_id: ict.id });
  });
  it.each([
    ["blank note", { reason: "  " }],
    ["no from bank", { fromBankAccountId: "" }],
    ["no to bank", { toBankAccountId: undefined }],
    ["zero amount", { amount: 0 }],
    ["same LLC", { toLlcId: "LLC-0001" }],
  ])("cash-only refuses %s and writes nothing", async (_n, over) => {
    await expect(createIntercompanyTransfer({ ...CASH, ...over, invoice: null, settlementType: "cash_only" })).rejects.toThrow();
    expect(Object.keys(h.ict)).toHaveLength(0);
    expect(h.audits).toHaveLength(0);
  });
  it("an ordinary transfer still requires an invoice and sends NO settlement_type key", async () => {
    await expect(createIntercompanyTransfer({ ...CASH, invoice: null })).rejects.toThrow("A target invoice is required.");
    h.invoices.inv1 = invoice();
    const { ict } = await createIntercompanyTransfer({ ...CASH, invoice: invoice() });
    expect("settlement_type" in ict).toBe(false);
    expect(h.invoiceWrites[0].patch.collections_hold_reason).toBe("funds_in_transit_intercompany");
  });
});

describe("confirm - cash only", () => {
  it.each(["pending", "in_transit"])("closes a %s row with a null invoice: no payment, no invoice, no hold, no sync", async (status) => {
    seedTransfer({ status });
    const res = await confirmIntercompanyTransfer({ ict: { id: "t1" } });
    expect(res.cashOnly).toBe(true);
    expect(h.ict.t1.status).toBe("confirmed");
    expect(h.ict.t1.confirmed_payment_id).toBeNull();
    expect(h.ict.t1.confirmed_by).toBe("Olive Manager");
    expect(h.payments).toEqual([]);
    expect(h.apply).not.toHaveBeenCalled();
    expect(h.invoiceWrites).toEqual([]);
    expect(h.syncCollections).not.toHaveBeenCalled();
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0].action).toBe("intercompany_transfer_confirmed");
  });

  it("AUDIT FAILURE leaves the status unchanged (audit is written first)", async () => {
    seedTransfer({ status: "in_transit" });
    h.auditFails = true;
    await expect(confirmIntercompanyTransfer({ ict: { id: "t1" } })).rejects.toThrow(/Audit log write failed/);
    expect(h.ict.t1.status).toBe("in_transit");
    expect(h.ict.t1.confirmed_at).toBeUndefined();
    expect(h.audits).toHaveLength(0);
    // retryable: once the audit store works, the same transfer confirms
    h.auditFails = false;
    await confirmIntercompanyTransfer({ ict: { id: "t1" } });
    expect(h.ict.t1.status).toBe("confirmed");
  });

  it("a second click after the first finished: already confirmed, still ONE audit row", async () => {
    seedTransfer();
    await confirmIntercompanyTransfer({ ict: { id: "t1" } });
    const again = await confirmIntercompanyTransfer({ ict: { id: "t1" } });
    expect(again.alreadyConfirmed).toBe(true);
    expect(h.audits).toHaveLength(1);
  });

  it("two clicks at the same moment: at most TWO audit rows, ONE confirmed state, no payment", async () => {
    seedTransfer();
    await Promise.all([confirmIntercompanyTransfer({ ict: { id: "t1" } }), confirmIntercompanyTransfer({ ict: { id: "t1" } })]);
    expect(h.audits.length).toBeGreaterThanOrEqual(1);
    expect(h.audits.length).toBeLessThanOrEqual(2);
    expect(Object.keys(h.ict)).toHaveLength(1);
    expect(h.ict.t1.status).toBe("confirmed");
    expect(h.payments).toEqual([]);
  });

  it("refuses a canceled transfer and writes nothing", async () => {
    seedTransfer({ status: "canceled" });
    await expect(confirmIntercompanyTransfer({ ict: { id: "t1" } })).rejects.toThrow(/canceled/);
    expect(h.audits).toHaveLength(0);
    expect(h.ict.t1.status).toBe("canceled");
  });

  it("refuses a cash-only row that lost its bank account or note (belt and braces with the DB CHECK)", async () => {
    seedTransfer({ to_bank_account_id: null });
    await expect(confirmIntercompanyTransfer({ ict: { id: "t1" } })).rejects.toThrow(/bank account/);
    expect(h.audits).toHaveLength(0);
    seedTransfer({ id: "t2", reason: " " });
    await expect(confirmIntercompanyTransfer({ ict: { id: "t2" } })).rejects.toThrow(/note/);
  });
});

describe("confirm - ordinary / legacy rows are unchanged", () => {
  it("a legacy no-invoice row that is NOT cash-only gets the clear message, not 'not found'", async () => {
    seedTransfer({ settlement_type: "apply_to_invoice", status: "in_transit" });
    await expect(confirmIntercompanyTransfer({ ict: { id: "t1" } })).rejects.toThrow(/no target invoice.*Cash transfer only/s);
    expect(h.ict.t1.status).toBe("in_transit");
    expect(h.payments).toEqual([]);
  });
  it("a row with NULL settlement_type (pre-migration) and an invoice still posts the payment", async () => {
    h.invoices.inv1 = invoice();
    seedTransfer({ settlement_type: undefined, invoice_id: "inv1", amount: 100 });
    const res = await confirmIntercompanyTransfer({ ict: { id: "t1" } });
    expect(res.payment).toBeTruthy();
    expect(h.payments).toHaveLength(1);
    expect(h.apply).toHaveBeenCalledTimes(1);
    expect(h.ict.t1.status).toBe("confirmed");
    expect(h.ict.t1.confirmed_payment_id).toBe(h.payments[0].id);
    expect(h.invoiceWrites.at(-1).patch).toEqual({ collections_hold_until: null, collections_hold_reason: null });
  });
});

describe("update - the in_transit exception", () => {
  it("converts an in_transit legacy row to cash-only when both banks and a note are given; status and start date stay", async () => {
    seedTransfer({ settlement_type: "apply_to_invoice", status: "in_transit", transfer_started_date: "2026-11-10", from_bank_account_id: null, to_bank_account_id: null, reason: null });
    const res = await updateIntercompanyTransfer({ ict: { id: "t1" }, ...CASH, invoice: null, settlementType: "cash_only" });
    expect(res.ok).toBe(true);
    expect(h.ict.t1).toMatchObject({ status: "in_transit", transfer_started_date: "2026-11-10", settlement_type: "cash_only", invoice_id: null, from_bank_account_id: "bank-from", to_bank_account_id: "bank-to" });
    expect(h.audits[0].action).toBe("intercompany_transfer_edited");
  });
  it.each([
    ["no note", { reason: "" }],
    ["no from bank", { fromBankAccountId: "" }],
    ["no to bank", { toBankAccountId: "" }],
  ])("in_transit conversion refuses %s and leaves the row alone", async (_n, over) => {
    seedTransfer({ settlement_type: "apply_to_invoice", status: "in_transit", from_bank_account_id: null, to_bank_account_id: null, reason: null });
    await expect(updateIntercompanyTransfer({ ict: { id: "t1" }, ...CASH, ...over, invoice: null, settlementType: "cash_only" })).rejects.toThrow();
    expect(h.ict.t1.settlement_type).toBe("apply_to_invoice");
  });
  it("an in_transit row is still NOT editable any other way (apply edit = no-op)", async () => {
    h.invoices.inv1 = invoice();
    seedTransfer({ settlement_type: "apply_to_invoice", status: "in_transit", invoice_id: "inv1", amount: 100 });
    const res = await updateIntercompanyTransfer({ ict: { id: "t1" }, ...CASH, amount: 90, invoice: invoice() });
    expect(res.noop).toBe(true);
    expect(h.ict.t1.amount).toBe(100);
  });
  it("converting an in_transit row that HAD an invoice releases that invoice's hold", async () => {
    h.invoices.inv1 = invoice({ collections_hold_until: "2026-12-01", collections_hold_reason: "funds_in_transit_intercompany" });
    seedTransfer({ settlement_type: "apply_to_invoice", status: "in_transit", invoice_id: "inv1" });
    await updateIntercompanyTransfer({ ict: { id: "t1" }, ...CASH, invoice: null, settlementType: "cash_only" });
    expect(h.invoiceWrites).toEqual([{ id: "inv1", patch: { collections_hold_until: null, collections_hold_reason: null } }]);
    expect(h.ict.t1.invoice_id).toBeNull();
  });
  it("a pending apply row converts to cash-only; a pending cash-only row switches back and resets settlement_type", async () => {
    h.invoices.inv1 = invoice();
    seedTransfer({ settlement_type: "apply_to_invoice", invoice_id: "inv1", amount: 100 });
    await updateIntercompanyTransfer({ ict: { id: "t1" }, ...CASH, invoice: null, settlementType: "cash_only" });
    expect(h.ict.t1.settlement_type).toBe("cash_only");
    expect(h.ict.t1.invoice_id).toBeNull();
    await updateIntercompanyTransfer({ ict: { id: "t1" }, ...CASH, amount: 100, invoice: invoice() });
    expect(h.ict.t1.settlement_type).toBe("apply_to_invoice");
    expect(h.ict.t1.invoice_id).toBe("inv1");
  });
  it("an ordinary pending edit sends no settlement_type key", async () => {
    h.invoices.inv1 = invoice();
    seedTransfer({ settlement_type: undefined, invoice_id: "inv1", amount: 100, reason: "x" });
    delete h.ict.t1.settlement_type;
    await updateIntercompanyTransfer({ ict: { id: "t1" }, ...CASH, amount: 90, invoice: invoice() });
    expect("settlement_type" in h.ict.t1).toBe(false);
  });
});

describe("mark in transit / cancel never need an invoice", () => {
  it("marks a cash-only row in transit without touching any invoice", async () => {
    seedTransfer();
    await markIntercompanyTransferInTransit({ ict: { id: "t1" }, transferStartedDate: "2026-11-24", newExpectedBy: "2026-11-30" });
    expect(h.ict.t1.status).toBe("in_transit");
    expect(h.invoiceWrites).toEqual([]);
  });
  it("cancels an in_transit cash-only row without touching any invoice", async () => {
    seedTransfer({ status: "in_transit" });
    await cancelIntercompanyTransfer({ ict: { id: "t1" }, cancelReason: "wrong account" });
    expect(h.ict.t1.status).toBe("canceled");
    expect(h.invoiceWrites).toEqual([]);
    expect(h.payments).toEqual([]);
  });
});

describe("logBillingAudit strict flag", () => {
  const EVENT = { resident_id: null, entity_type: "IntercompanyTransfer", entity_id: "t1", action: "x", performed_by: "Olive" };
  it("default stays non-fatal (every existing call site)", async () => {
    h.auditFails = true;
    await expect(logBillingAudit({ ...EVENT })).resolves.toBeUndefined();
  });
  it("strict:true rethrows", async () => {
    h.auditFails = true;
    await expect(logBillingAudit({ ...EVENT, strict: true })).rejects.toThrow(/Audit log write failed/);
  });
  it("strict:true writes a null-resident row normally", async () => {
    await logBillingAudit({ ...EVENT, strict: true });
    expect(h.audits[0].resident_id).toBeNull();
  });
});

describe("migration pins", () => {
  const dir = join(process.cwd(), "supabase/migrations");
  const file = readdirSync(dir).filter((f) => /_intercompany_transfer_cash_only\.sql$/.test(f));
  const SQL = readFileSync(join(dir, file[0] || "missing"), "utf8").replace(/--[^\n]*/g, "");
  it("exists exactly once, with a 14-digit version", () => {
    expect(file).toHaveLength(1);
    expect(file[0]).toMatch(/^\d{14}_/);
  });
  it("the CHECK list equals SETTLEMENT_TYPES", () => {
    const m = /settlement_type is null or settlement_type in \(([^)]*)\)/.exec(SQL);
    expect(m).toBeTruthy();
    const listed = [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
    expect(listed.sort()).toEqual([...SETTLEMENT_TYPES].sort());
  });
  it("the cash_only shape CHECK pins invoice, payment, both banks and the note", () => {
    const body = SQL.slice(SQL.indexOf("intercompany_transfer_cash_only_shape_check"));
    for (const frag of ["invoice_id is null", "confirmed_payment_id is null", "from_bank_account_id is not null", "to_bank_account_id is not null", "btrim(coalesce(reason"]) {
      expect(body).toContain(frag);
    }
  });
  it("is additive: no DROP, no UPDATE/DELETE of rows, no function, no grant, no RLS change", () => {
    expect(SQL).not.toMatch(/\bdrop\b/i);
    expect(SQL).not.toMatch(/\b(update|delete\s+from|insert\s+into)\b/i);
    expect(SQL).not.toMatch(/\b(create\s+(or\s+replace\s+)?function|grant|revoke|enable\s+row\s+level|policy)\b/i);
  });
  it("is idempotent: column IF NOT EXISTS and guarded constraints", () => {
    expect(SQL).toMatch(/add column if not exists settlement_type/i);
    expect((SQL.match(/if not exists \(\s*select 1 from pg_constraint/gi) || []).length).toBe(2);
  });
});
