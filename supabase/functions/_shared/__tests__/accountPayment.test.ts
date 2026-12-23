// The rules a payer's money follows, asserted without a deploy.
//
// The Deno function itself cannot run here, but everything that decides HOW
// MUCH may be paid and WHERE it lands is in this pure module — which is the
// half worth a test rather than a production charge.

import { describe, it, expect } from "vitest";
import {
  allocationsForRpc,
  buildAccount,
  cascadableExcessCents,
  daysOverdue,
  decodeAllocation,
  encodeAllocation,
  previewCascade,
  resolveSelection,
  skippedOlderInvoice,
} from "../accountPayment.ts";

const inv = (over: Record<string, unknown> = {}) => ({
  id: "link",
  number: "LLC0011-INV-2026-0023",
  period_start: "2026-08-01",
  period_end: "2026-08-31",
  due_date: "2026-08-05",
  created_at: "2026-08-01T00:00:00Z",
  balance: 650,
  status: "open",
  is_soft_deleted: false,
  voided_at: null,
  ...over,
});

/** Indy Glenbrook: $650 on the link, $15,850 across 14 invoices. */
const lindasAccount = () => {
  const older = Array.from({ length: 13 }, (_, i) => inv({
    id: `old-${i}`,
    number: `LLC0011-INV-2025-${String(i + 1).padStart(4, "0")}`,
    period_start: `2025-${String(i + 1).padStart(2, "0")}-01`,
    period_end: `2025-${String(i + 1).padStart(2, "0")}-28`,
    due_date: `2025-${String(i + 1).padStart(2, "0")}-05`,
    created_at: `2025-${String(i + 1).padStart(2, "0")}-01T00:00:00Z`,
    balance: 1169.230769,
  }));
  // 13 x 1169.23 = 15,200.00 to the cent once rounded per invoice.
  const evened = older.map((o, i) => ({ ...o, balance: i === 0 ? 1169.24 : 1169.23 }));
  return buildAccount(inv(), [...evened, inv()], 65000, "2026-09-03");
};

describe("buildAccount", () => {
  it("totals every open invoice for the account, not just the link's", () => {
    const account = lindasAccount();
    expect(account.invoiceCount).toBe(14);
    expect(account.totalCents).toBe(1585000);
  });

  it("degrades to this invoice alone when nothing else is collectible", () => {
    const account = buildAccount(inv(), [inv()], 65000, "2026-09-03");
    expect(account.invoiceCount).toBe(1);
    expect(account.totalCents).toBe(65000);
    expect(account.targets).toEqual([]);
  });

  it("excludes paid, void, soft-deleted, voided and zero-balance invoices", () => {
    const account = buildAccount(inv(), [
      inv(),
      inv({ id: "a", status: "paid", balance: 100 }),
      inv({ id: "b", status: "void", balance: 100 }),
      inv({ id: "c", is_soft_deleted: true, balance: 100 }),
      inv({ id: "d", voided_at: "2026-01-01T00:00:00Z", balance: 100 }),
      inv({ id: "e", balance: 0 }),
    ], 65000, "2026-09-03");
    expect(account.totalCents).toBe(65000);
    expect(account.invoiceCount).toBe(1);
  });

  it("lists oldest first, with the link's invoice in its place in that order", () => {
    const account = buildAccount(
      inv({ id: "link", period_start: "2026-08-01" }),
      [
        inv({ id: "link", period_start: "2026-08-01" }),
        inv({ id: "older", period_start: "2026-06-01", balance: 100 }),
        inv({ id: "newer", period_start: "2026-09-01", balance: 200 }),
      ],
      65000,
      "2026-09-03",
    );
    expect(account.invoices.map((i) => i.id)).toEqual(["older", "link", "newer"]);
    expect(account.invoices.find((i) => i.id === "link")?.isLinkInvoice).toBe(true);
  });

  it("takes the link invoice's balance from the caller's live figure", () => {
    // The row in `candidates` is stale at 650; the validated live balance is 500.
    const account = buildAccount(inv(), [inv({ balance: 650 })], 50000, "2026-09-03");
    expect(account.totalCents).toBe(50000);
    expect(account.invoices[0].balanceCents).toBe(50000);
  });
});

describe("daysOverdue", () => {
  it("counts whole calendar days, never through a Date parse", () => {
    expect(daysOverdue("2026-08-05", "2026-09-03")).toBe(29);
    expect(daysOverdue("2026-09-03", "2026-09-03")).toBe(0);
    // Not yet due is 0, never negative.
    expect(daysOverdue("2026-12-01", "2026-09-03")).toBe(0);
    expect(daysOverdue(null, "2026-09-03")).toBe(0);
  });
});

describe("cascadableExcessCents", () => {
  it("is amount minus balance for an invoice with no credits", () => {
    expect(cascadableExcessCents({
      amountCents: 1585000, invoiceTotalCents: 65000, invoiceAmountPaidCents: 0,
    })).toBe(1520000);
  });

  it("is zero when the payment does not exceed the invoice", () => {
    expect(cascadableExcessCents({
      amountCents: 65000, invoiceTotalCents: 65000, invoiceAmountPaidCents: 0,
    })).toBe(0);
    expect(cascadableExcessCents({
      amountCents: 5000, invoiceTotalCents: 65000, invoiceAmountPaidCents: 0,
    })).toBe(0);
  });

  it("counts payments already on the invoice, as the cascade does", () => {
    // $200 already paid on a $650 invoice; paying $450 clears it exactly.
    expect(cascadableExcessCents({
      amountCents: 45000, invoiceTotalCents: 65000, invoiceAmountPaidCents: 20000,
    })).toBe(0);
    expect(cascadableExcessCents({
      amountCents: 50000, invoiceTotalCents: 65000, invoiceAmountPaidCents: 20000,
    })).toBe(5000);
  });

  it("measures against total, so a credited invoice cascades LESS, not more", () => {
    // total 650, credits 200 -> balance 450. Paying the 450 balance moves
    // nothing onward, because the invoice is not yet paid up to its total.
    expect(cascadableExcessCents({
      amountCents: 45000, invoiceTotalCents: 65000, invoiceAmountPaidCents: 0,
    })).toBe(0);
  });
});

describe("previewCascade", () => {
  const targets = [
    { id: "a", number: "A", periodLabel: "", periodStart: null, dueDate: null, balanceCents: 30000, daysOverdue: 0, isLinkInvoice: false },
    { id: "b", number: "B", periodLabel: "", periodStart: null, dueDate: null, balanceCents: 20000, daysOverdue: 0, isLinkInvoice: false },
  ];

  it("fills the link's invoice first, then the targets in order", () => {
    expect(previewCascade({
      linkInvoiceId: "link", linkInvoiceNumber: "L",
      amountCents: 100000, excessCents: 35000, targets,
    })).toEqual([
      { invoiceId: "link", number: "L", amountCents: 65000 },
      { invoiceId: "a", number: "A", amountCents: 30000 },
      { invoiceId: "b", number: "B", amountCents: 5000 },
    ]);
  });

  it("names only the link's invoice when nothing spills over", () => {
    expect(previewCascade({
      linkInvoiceId: "link", linkInvoiceNumber: "L",
      amountCents: 65000, excessCents: 0, targets,
    })).toEqual([{ invoiceId: "link", number: "L", amountCents: 65000 }]);
  });

  it("invents no row for a remainder no invoice can absorb", () => {
    const rows = previewCascade({
      linkInvoiceId: "link", linkInvoiceNumber: "L",
      amountCents: 200000, excessCents: 135000, targets,
    });
    expect(rows.map((r) => r.amountCents)).toEqual([65000, 30000, 20000]);
    // 135000 excess, 50000 of targets: the 85000 remainder becomes an
    // overpayment credit on the link's invoice and is named nowhere.
    expect(rows.reduce((s, r) => s + r.amountCents, 0)).toBe(115000);
  });
});

describe("resolveSelection", () => {
  const account = () => buildAccount(
    inv(),
    [inv(), inv({ id: "older", number: "OLD", period_start: "2026-01-01", balance: 200 })],
    65000,
    "2026-09-03",
  );

  it("accepts invoices from the account and totals them", () => {
    const out = resolveSelection(
      [{ invoice_id: "link", amount_cents: 65000 }, { invoice_id: "older", amount_cents: 20000 }],
      account(),
    );
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.totalCents).toBe(85000);
      // Back into the cascade's order: oldest first.
      expect(out.rows.map((r) => r.invoiceId)).toEqual(["older", "link"]);
    }
  });

  it("refuses an invoice the token's account does not contain", () => {
    const out = resolveSelection([{ invoice_id: "someone-elses", amount_cents: 100 }], account());
    expect(out.ok).toBe(false);
    // And says nothing about whether that id exists.
    if (!out.ok) expect(out.message).not.toMatch(/someone-elses/);
  });

  it("refuses more than an invoice owes", () => {
    const out = resolveSelection([{ invoice_id: "older", amount_cents: 20001 }], account());
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toBe("amount_exceeds_invoice");
  });

  it("refuses an empty selection, a duplicate, and a non-integer amount", () => {
    expect(resolveSelection([], account()).ok).toBe(false);
    expect(resolveSelection(null, account()).ok).toBe(false);
    expect(resolveSelection(
      [{ invoice_id: "link", amount_cents: 1 }, { invoice_id: "link", amount_cents: 1 }],
      account(),
    ).ok).toBe(false);
    expect(resolveSelection([{ invoice_id: "link", amount_cents: 10.5 }], account()).ok).toBe(false);
    expect(resolveSelection([{ invoice_id: "link", amount_cents: 0 }], account()).ok).toBe(false);
  });
});

describe("skippedOlderInvoice", () => {
  const account = () => buildAccount(
    inv(),
    [inv(), inv({ id: "older", number: "OLD", period_start: "2026-01-01", balance: 200 })],
    65000,
    "2026-09-03",
  );

  it("names the older invoice being stepped over", () => {
    expect(skippedOlderInvoice(["link"], account())?.number).toBe("OLD");
  });

  it("is silent when the oldest is included, or nothing is chosen", () => {
    expect(skippedOlderInvoice(["older", "link"], account())).toBeNull();
    expect(skippedOlderInvoice(["older"], account())).toBeNull();
    expect(skippedOlderInvoice([], account())).toBeNull();
  });
});

describe("allocation on the PaymentIntent", () => {
  const rows = Array.from({ length: 14 }, (_, i) => ({
    invoiceId: `11111111-2222-3333-4444-${String(i).padStart(12, "0")}`,
    number: `INV-${i}`,
    amountCents: 1000 + i,
  }));

  it("chunks rather than truncates, and every value fits Stripe's limit", () => {
    const chunks = encodeAllocation(rows);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(500);
  });

  it("round-trips every entry through metadata keys", () => {
    const metadata: Record<string, string> = {};
    encodeAllocation(rows).forEach((chunk, i) => { metadata[`alloc_${i}`] = chunk; });
    const back = decodeAllocation(metadata);
    expect(back).toHaveLength(14);
    expect(back).toEqual(rows.map((r) => ({ invoiceId: r.invoiceId, amountCents: r.amountCents })));
  });

  it("reads nothing out of metadata that carries no allocation", () => {
    expect(decodeAllocation({ care_amount_cents: "65000" })).toEqual([]);
    expect(decodeAllocation(null)).toEqual([]);
  });

  it("hands record_portal_payment dollars, not cents", () => {
    expect(allocationsForRpc([{ invoiceId: "x", amountCents: 65000 }]))
      .toEqual([{ invoice_id: "x", amount: 650 }]);
  });
});
