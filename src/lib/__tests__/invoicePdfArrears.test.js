import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { buildInvoicePdfBase64 } from "@/lib/invoicePdfGenerator";
import { loadArrearsBlock } from "../../../supabase/functions/_shared/invoiceArrears.ts";

// The CRM invoice PDF ("View PDF", "Download PDF", print, Manual Delivery
// Queue) draws the "WHAT IS OWED" block from the SAME loader the emailed PDF
// uses (supabase/functions/_shared/invoiceArrears.ts). These tests pin:
//   1) a resident shaped like Linda Mendez's account (Oct invoice $600, older
//      unpaid invoices, an active $50 pay-down plan) gets the block with
//      $650 total due this month;
//   2) an invoice with nothing behind it renders byte-for-byte as before.

const PAYER = "payer-private";
const RES = "res-linda";

const inv = (id, number, period_start, period_end, due_date, balance, status = "open", over = {}) => ({
  id, number, period_start, period_end, due_date,
  created_at: `${period_start}T00:00:00Z`,
  balance, total: balance, status, resident_id: RES, payer_alias_id: PAYER,
  is_soft_deleted: false, voided_at: null, ...over,
});

const CURRENT = inv("cur", "LLC0011-INV-2026-0033", "2026-10-01", "2026-10-31", "2026-10-05", 600);
const ACCOUNT = [
  inv("a1", "1151092-LM", "2024-05-01", "2024-05-31", "2024-05-05", 1600),
  inv("a2", "1151099-LM", "2024-06-01", "2024-06-30", "2024-06-04", 1300),
  inv("a3", "1151316-LM", "2026-06-01", "2026-06-30", "2026-06-04", 1600),
  inv("p1", "LLC0011-INV-2026-0023", "2026-09-01", "2026-09-30", "2026-09-04", 0, "paid"),
  CURRENT,
  // Newer than the current invoice: never "past due" relative to it.
  inv("n1", "LLC0011-INV-2026-0045", "2026-11-01", "2026-11-30", "2026-11-04", 600),
];

/** Minimal chainable stand-in for supabase-js: every query ends at .limit(). */
function fakeSupa({ invoices, cases, plans }) {
  return {
    from(table) {
      const rows = table === "accounting_invoice" ? invoices
        : table === "collection_case" ? cases
        : table === "collection_payment_plan" ? plans
        : [];
      const q = {
        select: () => q, eq: () => q, neq: () => q, in: () => q,
        limit: async () => ({ data: rows, error: null }),
      };
      return q;
    },
  };
}

const baseDoc = (over = {}) => ({
  invoice: { ...CURRENT, subtotal: 600, tax: 0, date: "2026-10-01", delivery_email: "payer@example.com" },
  facility: { name: "#11 Example Home", address: "1 Main St", facility_type: "main" },
  billingEntity: null,
  resident: { first_name: "Linda", last_name: "Mendez" },
  lineItems: [{ description: "Room and board | Oct 1 – Oct 31", quantity: 1, unit_price: 600, amount: 600 }],
  payerAlias: { canonical: "private_pay" },
  llc: null,
  ...over,
});

const pdfText = (b64) => Buffer.from(b64, "base64").toString("latin1");
// jsPDF writes a random file /ID into the trailer; everything else is content.
const withoutFileId = (b64) => pdfText(b64).replace(/\/ID \[[^\]]*\]/, "");

describe("CRM invoice PDF — What is owed", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-30T12:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("Linda-shaped account: $600 this invoice + $50 instalment = $650 total due this month", async () => {
    const block = await loadArrearsBlock(
      fakeSupa({
        invoices: ACCOUNT,
        cases: [{ id: "case1" }],
        plans: [{ kind: "pay_down", expected_amount: 50, expected_day: 20, expect_full_by_day: null, installments_per_period: null, status: "active" }],
      }),
      CURRENT,
    );
    expect(block).not.toBeNull();
    expect(block.currentAmount).toBe(600);
    expect(block.pastDueTotal).toBe(4500);
    expect(block.rows.map((r) => [r.label, r.amount])).toEqual([
      ["Current period", 600],
      ["Past due balance (see below)", 4500],
      ["Payment plan instalment due this month", 50],
    ]);
    expect(block.totalRow).toMatchObject({ label: "Total due this month", amount: 650 });
    expect(block.invoices.map((i) => i.number)).toEqual(["1151092-LM", "1151099-LM", "1151316-LM"]);

    const text = pdfText(buildInvoicePdfBase64({ ...baseDoc(), arrears: block }));
    expect(text).toContain("WHAT IS OWED");
    expect(text).toContain("Payment plan instalment due this month");
    expect(text).toContain("Total due this month");
    expect(text).toContain("$650.00");
    expect(text).toContain("$50.00");
    expect(text).toContain("PAST DUE INVOICES");
    for (const n of ["1151092-LM", "1151099-LM", "1151316-LM"]) expect(text).toContain(n);
    // The invoice's own total is unchanged.
    expect(text).toContain("TOTAL DUE:");
    expect(text).toContain("$600.00");
  });

  it("a long past-due list paginates instead of drawing off the page", async () => {
    const many = Array.from({ length: 60 }, (_, i) =>
      inv(`o${i}`, `OLD-${i}`, `2020-${String((i % 12) + 1).padStart(2, "0")}-01`, null, null, 100 + i));
    const block = await loadArrearsBlock(fakeSupa({ invoices: [...many, CURRENT], cases: [], plans: [] }), CURRENT);
    expect(block.invoices).toHaveLength(60);
    const text = pdfText(buildInvoicePdfBase64({ ...baseDoc(), arrears: block }));
    expect(text).toContain("OLD-59");
    expect((text.match(/\/Type \/Page\b/g) || []).length).toBeGreaterThan(1);
  });

  it("no past-due balance and no plan: no block, PDF identical to before", async () => {
    const clean = [inv("x0", "OLD-PAID", "2026-09-01", "2026-09-30", "2026-09-04", 0, "paid"), CURRENT];
    const block = await loadArrearsBlock(fakeSupa({ invoices: clean, cases: [], plans: [] }), CURRENT);
    expect(block).toBeNull();

    const withNull = buildInvoicePdfBase64({ ...baseDoc(), arrears: block });
    const legacyCall = buildInvoicePdfBase64(baseDoc()); // no arrears argument at all
    expect(withoutFileId(withNull)).toBe(withoutFileId(legacyCall));
    expect(pdfText(withNull)).not.toContain("WHAT IS OWED");
  });

  it("a failed read never blocks the PDF", async () => {
    const broken = { from() { throw new Error("network"); } };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await loadArrearsBlock(broken, CURRENT)).toBeNull();
    warn.mockRestore();
  });
});
