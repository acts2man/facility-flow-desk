// Intercompany transfer "cash transfer only": the service rules, the audit-first
// confirm order, the in_transit conversion exception, and the migration's pins.
// The database half (the two CHECKs) is proven by
// supabase/tests/intercompany_cash_only/01_rollback_test.sql.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

// ── In-memory fake of the entity layer ──────────────────────────────────────
const h = vi.hoisted(() => ({
  ict: {}, invoices: {}, audits: [], payments: [], invoiceWrites: [], auditFails: false, updates: [], onAudit: null,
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
          update: async (id, patch) => { h.updates.push({ id, patch }); h.ict[id] = { ...h.ict[id], ...patch }; return { ...h.ict[id] }; },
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
            if (h.onAudit) await h.onAudit();   // lets a test make "another confirm finishes while this one is auditing" happen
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
  inTransitConversionChanges, splitPendingByCheckGroup,
} from "@/lib/intercompanyTransferSettlement";
import { logBillingAudit, resetAuditIdentityCache } from "@/lib/billingAudit";

const BANKS = { fromBankAccountId: "bank-from", toBankAccountId: "bank-to" };
const CASH = { fromLlcId: "LLC-0001", toLlcId: "LLC-0002", amount: 250, reason: "Invoices 1041-1043 were already paid by check", reasonId: "r1", expectedBy: "2026-12-01", reference: "ICT cash", ...BANKS };

const seedTransfer = (over = {}) => {
  const row = {
    id: "t1", status: "pending", from_llc_id: "LLC-0001", to_llc_id: "LLC-0002", resident_id: null, invoice_id: null,
    amount: 250, reference: "ICT cash", reason: "Already paid", reason_id: "r1",
    from_bank_account_id: "bank-from", to_bank_account_id: "bank-to", settlement_type: "cash_only",
    confirmed_payment_id: null, payment_method: "intercompany", expected_by: "2026-12-01", ...over,
  };
  h.ict[row.id] = row;
  return row;
};
const invoice = (over = {}) => ({ id: "inv1", number: "LLC02-INV-2026-0001", balance: 300, status: "open", facility_id: "f1", customer_id: "c1", payer_alias_id: "p1", resident_id: "res-1", ...over });

beforeEach(() => {
  for (const k of Object.keys(h.ict)) delete h.ict[k];
  for (const k of Object.keys(h.invoices)) delete h.invoices[k];
  h.audits.length = 0; h.payments.length = 0; h.invoiceWrites.length = 0; h.updates.length = 0; h.auditFails = false; h.onAudit = null;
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

  // What is guaranteed for two clicks at the same moment - and ONLY this: at most two
  // audit rows, one confirmed state, no payment. It is NOT a guarantee that the status
  // is written once: overlapping clicks can both pass the re-read and both write the
  // same `confirmed` values.
  it("two clicks at the same moment: at most TWO audit rows, ONE confirmed state, NO payment (not a once-only status write)", async () => {
    seedTransfer();
    await Promise.all([confirmIntercompanyTransfer({ ict: { id: "t1" } }), confirmIntercompanyTransfer({ ict: { id: "t1" } })]);
    expect(h.audits.length).toBeGreaterThanOrEqual(1);
    expect(h.audits.length).toBeLessThanOrEqual(2);
    expect(Object.keys(h.ict)).toHaveLength(1);
    expect(h.ict.t1.status).toBe("confirmed");
    expect(h.payments).toEqual([]);
  });

  // The ONE thing the re-read before the status write does: if another confirm has
  // already finished writing `confirmed` by the time this one has written its audit
  // row, this one writes no second status update (and returns alreadyConfirmed).
  it("re-read: another confirm that already finished during this one's audit write -> no second status update", async () => {
    seedTransfer({ status: "in_transit" });
    h.onAudit = async () => { h.ict.t1.status = "confirmed"; h.ict.t1.confirmed_at = "earlier"; };
    const res = await confirmIntercompanyTransfer({ ict: { id: "t1" } });
    expect(res.alreadyConfirmed).toBe(true);
    expect(h.updates.filter((u) => u.patch.status === "confirmed")).toEqual([]);
    expect(h.ict.t1.confirmed_at).toBe("earlier");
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
  it("an ordinary pending edit sends no settlement_type and no resident_id key", async () => {
    h.invoices.inv1 = invoice();
    seedTransfer({ settlement_type: undefined, invoice_id: "inv1", amount: 100, reason: "x", resident_id: "res-1" });
    delete h.ict.t1.settlement_type;
    await updateIntercompanyTransfer({ ict: { id: "t1" }, ...CASH, amount: 90, invoice: invoice() });
    expect("settlement_type" in h.ict.t1).toBe(false);
    const patch = h.updates.at(-1).patch;
    expect("settlement_type" in patch).toBe(false);
    expect("resident_id" in patch).toBe(false);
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


// ═════════════════════════════════════════════════════════════════════════════
// Fixes from the PR #1145 self-review
// ═════════════════════════════════════════════════════════════════════════════

describe("FIX 1 - switching a cash-only row back to apply takes the invoice's resident", () => {
  it("a resident-less cash-only row switched to apply, then confirmed, mints a payment WITH the invoice's resident", async () => {
    h.invoices.inv1 = invoice({ resident_id: "res-9", balance: 300 });
    seedTransfer({ settlement_type: "cash_only", resident_id: null, status: "pending", amount: 100 });
    await updateIntercompanyTransfer({ ict: { id: "t1" }, ...CASH, amount: 100, invoice: invoice({ resident_id: "res-9" }) });
    expect(h.ict.t1).toMatchObject({ settlement_type: "apply_to_invoice", invoice_id: "inv1", resident_id: "res-9" });

    await confirmIntercompanyTransfer({ ict: { id: "t1" } });
    expect(h.payments).toHaveLength(1);
    expect(h.payments[0].resident_id).toBe("res-9");
    expect(h.apply.mock.calls[0][0].residentId).toBe("res-9");
    expect(h.syncCollections).toHaveBeenCalledWith("res-9");
  });
  it("the audit row of the switch-back names that resident too", async () => {
    h.invoices.inv1 = invoice({ resident_id: "res-9" });
    seedTransfer({ settlement_type: "cash_only", resident_id: null, amount: 100 });
    await updateIntercompanyTransfer({ ict: { id: "t1" }, ...CASH, amount: 100, invoice: invoice({ resident_id: "res-9" }) });
    expect(h.audits.at(-1).resident_id).toBe("res-9");
  });
  it("refuses an invoice with no resident (nothing is written)", async () => {
    h.invoices.inv1 = invoice({ resident_id: null });
    seedTransfer({ settlement_type: "cash_only", resident_id: null, amount: 100 });
    await expect(updateIntercompanyTransfer({ ict: { id: "t1" }, ...CASH, amount: 100, invoice: invoice({ resident_id: null }) })).rejects.toThrow(/no resident/);
    expect(h.updates).toEqual([]);
    expect(h.ict.t1.settlement_type).toBe("cash_only");
  });
  it("refuses an invoice for a DIFFERENT resident than the one the row already has", async () => {
    h.invoices.inv1 = invoice({ resident_id: "res-2" });
    seedTransfer({ settlement_type: "cash_only", resident_id: "res-1", amount: 100 });
    await expect(updateIntercompanyTransfer({ ict: { id: "t1" }, ...CASH, amount: 100, invoice: invoice({ resident_id: "res-2" }) })).rejects.toThrow(/different resident/);
    expect(h.updates).toEqual([]);
  });
  it("a switch-back for a row that already has the same resident keeps it", async () => {
    h.invoices.inv1 = invoice({ resident_id: "res-1" });
    seedTransfer({ settlement_type: "cash_only", resident_id: "res-1", amount: 100 });
    await updateIntercompanyTransfer({ ict: { id: "t1" }, ...CASH, amount: 100, invoice: invoice({ resident_id: "res-1" }) });
    expect(h.ict.t1.resident_id).toBe("res-1");
  });
});

describe("FIX 2 - converting a grouped line leaves its check group", () => {
  it("a pending line with a check_group_id is converted: check_group_id is cleared", async () => {
    h.invoices.inv1 = invoice();
    seedTransfer({ settlement_type: "apply_to_invoice", invoice_id: "inv1", check_group_id: "grp-1", resident_id: "res-1" });
    await updateIntercompanyTransfer({ ict: { id: "t1" }, ...CASH, invoice: null, settlementType: "cash_only" });
    expect(h.ict.t1.check_group_id).toBeNull();
    expect(h.updates.at(-1).patch.check_group_id).toBeNull();
    expect(h.audits.at(-1).notes).toMatch(/check group/i);
  });
  it("the converted line is a SINGLE on the Pending tab; its former siblings stay grouped", async () => {
    const mk = (id, extra = {}) => ({ id, status: "pending", check_group_id: "grp-1", settlement_type: "apply_to_invoice", invoice_id: `inv-${id}`, ...extra });
    seedTransfer({ id: "t1", settlement_type: "apply_to_invoice", invoice_id: "inv1", check_group_id: "grp-1" });
    const before = splitPendingByCheckGroup([mk("t1"), mk("t2"), mk("t3")]);
    expect(before.groups).toHaveLength(1);
    expect(before.groups[0].lines.map((t) => t.id)).toEqual(["t1", "t2", "t3"]);

    await updateIntercompanyTransfer({ ict: { id: "t1" }, ...CASH, invoice: null, settlementType: "cash_only" });
    const after = splitPendingByCheckGroup([{ ...mk("t1"), ...h.ict.t1 }, mk("t2"), mk("t3")]);
    expect(after.singles.map((t) => t.id)).toEqual(["t1"]);
    expect(after.groups[0].lines.map((t) => t.id)).toEqual(["t2", "t3"]);   // "Confirm group" now covers only these two
  });
  it("belt and braces: a cash-only row that STILL carries a check_group_id is never put in a group", () => {
    const cash = { id: "c1", status: "pending", check_group_id: "grp-1", settlement_type: "cash_only" };
    const apply = { id: "a1", status: "pending", check_group_id: "grp-1", settlement_type: "apply_to_invoice", invoice_id: "x" };
    const r = splitPendingByCheckGroup([cash, apply]);
    expect(r.singles.map((t) => t.id)).toEqual(["c1"]);
    expect(r.groups[0].lines.map((t) => t.id)).toEqual(["a1"]);
  });
  it("an in-transit conversion also clears check_group_id", async () => {
    seedTransfer({ settlement_type: "apply_to_invoice", status: "in_transit", check_group_id: "grp-2" });
    await updateIntercompanyTransfer({ ict: { id: "t1" }, ...CASH, invoice: null, settlementType: "cash_only" });
    expect(h.ict.t1.check_group_id).toBeNull();
  });
});

describe("FIX 3 - in-transit conversion: ONLY the bank accounts and the note may change", () => {
  const seedInTransit = (over = {}) => seedTransfer({
    settlement_type: "apply_to_invoice", status: "in_transit", resident_id: "res-1", invoice_id: null,
    from_bank_account_id: null, to_bank_account_id: null, reason: null, transfer_started_date: "2026-11-10", ...over,
  });
  const CONVERT = { ...CASH, invoice: null, settlementType: "cash_only", residentId: "res-1" };

  it("allowed: banks + note change; the update writes ONLY those fields (plus the settlement bits)", async () => {
    seedInTransit();
    await updateIntercompanyTransfer({ ict: { id: "t1" }, ...CONVERT, fromBankAccountId: "bank-A", toBankAccountId: "bank-B", reason: "  Paid already  " });
    const patch = h.updates.at(-1).patch;
    expect(Object.keys(patch).sort()).toEqual(["check_group_id", "from_bank_account_id", "invoice_id", "reason", "settlement_type", "to_bank_account_id"]);
    expect(patch).toMatchObject({ from_bank_account_id: "bank-A", to_bank_account_id: "bank-B", reason: "Paid already", invoice_id: null, settlement_type: "cash_only" });
    expect(h.ict.t1).toMatchObject({ status: "in_transit", amount: 250, from_llc_id: "LLC-0001", to_llc_id: "LLC-0002", resident_id: "res-1", expected_by: "2026-12-01", transfer_started_date: "2026-11-10" });
  });
  it.each([
    ["amount", { amount: 251 }],
    ["from LLC", { fromLlcId: "LLC-0009" }],
    ["to LLC", { toLlcId: "LLC-0010" }],
    ["resident", { residentId: "res-2" }],
    ["expected-by date", { expectedBy: "2027-01-01" }],
    ["reference", { reference: "different" }],
    ["reason category", { reasonId: "r-other" }],
    ["payment method", { paymentMethod: "wire" }],
  ])("refuses a change to %s, names it, and writes nothing", async (label, over) => {
    seedInTransit();
    await expect(updateIntercompanyTransfer({ ict: { id: "t1" }, ...CONVERT, ...over })).rejects.toThrow(new RegExp(`Not allowed to change: .*${label}`));
    expect(h.updates).toEqual([]);
    expect(h.audits).toEqual([]);
    expect(h.ict.t1.settlement_type).toBe("apply_to_invoice");
  });
  it("an in-transit row that HAS an invoice is detached and its hold released - banks + note still the only changes", async () => {
    h.invoices.inv1 = invoice({ collections_hold_until: "2026-12-01", collections_hold_reason: "funds_in_transit_intercompany" });
    seedInTransit({ invoice_id: "inv1" });
    await updateIntercompanyTransfer({ ict: { id: "t1" }, ...CONVERT });
    expect(h.ict.t1.invoice_id).toBeNull();
    expect(h.invoiceWrites).toEqual([{ id: "inv1", patch: { collections_hold_until: null, collections_hold_reason: null } }]);
    expect(h.audits.at(-1).notes).toMatch(/detached and its collections hold released/);
  });
  it("a legacy row with no category / expected date can still be converted (stored values are kept, not required)", async () => {
    seedInTransit({ reason_id: null, expected_by: null });
    await updateIntercompanyTransfer({ ict: { id: "t1" }, ...CONVERT, reasonId: "", expectedBy: "" });
    expect(h.ict.t1.settlement_type).toBe("cash_only");
    expect(h.ict.t1.reason_id).toBeNull();
  });
  it("a PENDING conversion is unchanged: it may still change the amount and the LLCs", async () => {
    seedTransfer({ settlement_type: "apply_to_invoice", status: "pending", invoice_id: "inv1" });
    h.invoices.inv1 = invoice();
    await updateIntercompanyTransfer({ ict: { id: "t1" }, ...CASH, invoice: null, settlementType: "cash_only", amount: 300, toLlcId: "LLC-0005" });
    expect(h.ict.t1).toMatchObject({ amount: 300, to_llc_id: "LLC-0005", settlement_type: "cash_only" });
  });
  it("inTransitConversionChanges: unsupplied fields count as unchanged; '' and null are the same", () => {
    const fresh = { amount: 250, from_llc_id: "A", to_llc_id: "B", resident_id: null, expected_by: null, reference: "r", reason_id: null, payment_method: null };
    expect(inTransitConversionChanges(fresh, {})).toEqual([]);
    expect(inTransitConversionChanges(fresh, { amount: "250.00", residentId: "", expectedBy: "", reasonId: "", paymentMethod: "intercompany" })).toEqual([]);
    expect(inTransitConversionChanges(fresh, { amount: 1, fromLlcId: "Z", residentId: "x" })).toEqual(["amount", "from LLC", "resident"]);
  });
});
