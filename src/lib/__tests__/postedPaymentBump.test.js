import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { bumpedInvoiceFields, creditInvoiceForPostedPayment } from "@/lib/postedPaymentBump";

// A tiny in-memory stand-in for base44.entities that behaves like the database
// after migration 20261216104500: inserting an overpayment moves the extra to
// the older open invoice and reduces the payment row, AFTER the insert returns.
function fakeDb() {
  const invoices = {
    A: { id: "A", total: 1000, amount_paid: 0, credits_applied: 0, write_offs_applied: 0, balance: 1000, status: "open" },
    B: { id: "B", total: 600, amount_paid: 0, credits_applied: 0, write_offs_applied: 0, balance: 600, status: "overdue" },
  };
  const payments = {};
  let n = 0;
  const entities = {
    AccountingPayment: {
      async create(row) {
        const id = `p${++n}`;
        const returned = { ...row, id };
        payments[id] = { ...row, id };
        const inv = invoices[row.invoice_id];
        const extra = Math.max(0, row.amount - Math.max(inv.balance, 0));
        if (extra > 0 && row.invoice_id === "A" && invoices.B.balance > 0) {
          const take = Math.min(extra, invoices.B.balance);
          invoices.B.amount_paid += take;
          invoices.B.balance -= take;
          payments[id].amount = row.amount - take;
        }
        return returned; // the insert's RETURNING: still the full amount
      },
      async get(id) { return payments[id] ? { ...payments[id] } : null; },
    },
    AccountingInvoice: {
      async get(id) { return invoices[id] ? { ...invoices[id] } : null; },
      async update(id, f) { Object.assign(invoices[id], f); },
    },
  };
  return { entities, invoices, payments };
}

describe("creditInvoiceForPostedPayment", () => {
  it("credits only what stayed on the invoice, so the extra is counted once", async () => {
    const db = fakeDb();
    const staleInvoice = { ...db.invoices.A };
    const payment = await db.entities.AccountingPayment.create({ invoice_id: "A", amount: 1500 });
    const out = await creditInvoiceForPostedPayment({ entities: db.entities, payment, invoice: staleInvoice, typedAmount: 1500 });
    expect(out.amountApplied).toBe(1000);
    expect(db.invoices.A).toMatchObject({ amount_paid: 1000, balance: 0, status: "paid" });
    expect(db.invoices.B).toMatchObject({ amount_paid: 500, balance: 100 });
    // payer net: 1,600 billed - 1,500 received = 100 (the old code gave -400)
    const net = db.invoices.A.balance + db.invoices.B.balance;
    expect(net).toBe(100);
  });

  it("uses the fresh invoice, not a stale copy an earlier split line changed", async () => {
    const db = fakeDb();
    const staleB = { ...db.invoices.B };
    const pA = await db.entities.AccountingPayment.create({ invoice_id: "A", amount: 1200 }); // 200 lands on B
    await creditInvoiceForPostedPayment({ entities: db.entities, payment: pA, invoice: db.invoices.A, typedAmount: 1200 });
    const pB = await db.entities.AccountingPayment.create({ invoice_id: "B", amount: 400 });
    await creditInvoiceForPostedPayment({ entities: db.entities, payment: pB, invoice: staleB, typedAmount: 400 });
    expect(db.invoices.B).toMatchObject({ amount_paid: 600, balance: 0, status: "paid" });
  });

  it("uses the typed amount only when no reader exists (test doubles)", async () => {
    const updates = [];
    const entities = {
      AccountingPayment: {},
      AccountingInvoice: { async update(id, f) { updates.push([id, f]); } },
    };
    const inv = { id: "X", total: 300, amount_paid: 0, credits_applied: 0, write_offs_applied: 0, status: "open" };
    const out = await creditInvoiceForPostedPayment({ entities, payment: { id: "p" }, invoice: inv, typedAmount: 300 });
    expect(out.amountApplied).toBe(300);
    expect(updates[0][1]).toMatchObject({ amount_paid: 300, balance: 0, status: "paid" });
  });

  it("stops, and leaves the invoice alone, when the row read back fails", async () => {
    const updates = [];
    const entities = {
      AccountingPayment: { async get() { return null; } },
      AccountingInvoice: { async get() { return null; }, async update(id, f) { updates.push([id, f]); } },
    };
    const inv = { id: "X", total: 300, amount_paid: 0, credits_applied: 0, write_offs_applied: 0, status: "open" };
    await expect(creditInvoiceForPostedPayment({ entities, payment: { id: "p" }, invoice: inv, typedAmount: 300 }))
      .rejects.toThrow(/could not be read back/);
    expect(updates).toHaveLength(0);
  });
});

describe("bumpedInvoiceFields", () => {
  it("rounds to cents and recomputes balance from scratch", () => {
    const f = bumpedInvoiceFields({ total: 100, amount_paid: 0.1, credits_applied: 0, write_offs_applied: 0, status: "open" }, 0.2);
    expect(f.amount_paid).toBe(0.3);
    expect(f.balance).toBe(99.7);
  });
});

describe("the posting screens use the helper", () => {
  const read = (p) => fs.readFileSync(path.resolve(__dirname, "..", "..", p), "utf8");
  it.each(["lib/applyDepositAcrossInvoices.js", "pages/MobilePostPayment.jsx"])("%s bumps by the re-read row", (f) => {
    const src = read(f);
    expect(src).toContain("creditInvoiceForPostedPayment(");
    expect(src).not.toMatch(/amount_paid \|\| 0\) \+ (amount|paymentAmount)/);
  });
});
