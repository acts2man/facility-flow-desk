// What the hosted pay page shows and refuses, asserted without a browser.
//
// These are the DISPLAY copies of rules the server enforces for real. They are
// worth testing anyway: they are what stops a payer being told "yes" and then
// "no" a round trip later, and the defensive defaults are what keep a page
// published through Lovable working against a pay-portal that predates it.

import { describe, it, expect } from "vitest";
import {
  accountInvoices,
  accountSummary,
  allocationsPayload,
  appliedInvoicesSentence,
  centsToInput,
  initialSelection,
  inputToCents,
  selectionError,
  selectionTotalCents,
  skippedOlderInvoice,
} from "@/lib/payAccount";

/** Indy Glenbrook's quote: $650 on the link, $15,850 across 14 invoices. */
const lindasQuote = (over = {}) => ({
  balance_cents: 65000,
  account_balance_cents: 1585000,
  account_invoice_count: 14,
  max_payment_cents: 1585000,
  min_payment_cents: 100,
  cascade_note: "Anything above $650.00 is applied to your oldest unpaid invoices.",
  account_invoices: [
    { invoice_id: "old", number: "OLD", period: "2025-05-01 to 2025-05-31", due_date: "2025-06-05", balance_cents: 1520000, days_overdue: 455, is_link_invoice: false },
    { invoice_id: "link", number: "LLC0011-INV-2026-0023", period: "2026-08-01 to 2026-08-31", due_date: "2026-09-05", balance_cents: 65000, days_overdue: 0, is_link_invoice: true },
  ],
  ...over,
});

describe("accountSummary", () => {
  it("reads the account balance, the count and the cap", () => {
    const s = accountSummary(lindasQuote());
    expect(s.balanceCents).toBe(65000);
    expect(s.accountCents).toBe(1585000);
    expect(s.invoiceCount).toBe(14);
    expect(s.maxPaymentCents).toBe(1585000);
    expect(s.hasArrears).toBe(true);
  });

  it("falls back to this invoice alone against a pay-portal that predates it", () => {
    // A published bundle talking to an older function: no account fields at all.
    const s = accountSummary({ balance_cents: 65000, min_payment_cents: 100 });
    expect(s.accountCents).toBe(65000);
    expect(s.invoiceCount).toBe(1);
    expect(s.maxPaymentCents).toBe(65000);
    expect(s.hasArrears).toBe(false);
  });

  it("never lets a short or garbage account read narrow the invoice's own cap", () => {
    const s = accountSummary({ balance_cents: 65000, account_balance_cents: 100, max_payment_cents: "nope" });
    expect(s.accountCents).toBe(65000);
    expect(s.maxPaymentCents).toBe(65000);
  });

  it("does not claim arrears from a count of one", () => {
    // One invoice whose account balance somehow reads higher: not arrears.
    const s = accountSummary({ balance_cents: 65000, account_balance_cents: 70000, account_invoice_count: 1 });
    expect(s.hasArrears).toBe(false);
  });
});

describe("accountInvoices", () => {
  it("preserves the server's oldest-first order — the order money lands in", () => {
    expect(accountInvoices(lindasQuote()).map((i) => i.invoiceId)).toEqual(["old", "link"]);
  });

  it("drops rows with no id or nothing outstanding", () => {
    const rows = accountInvoices(lindasQuote({
      account_invoices: [
        { invoice_id: "", number: "X", balance_cents: 100 },
        { invoice_id: "y", number: "Y", balance_cents: 0 },
        { invoice_id: "z", number: "Z", balance_cents: 500 },
      ],
    }));
    expect(rows.map((r) => r.invoiceId)).toEqual(["z"]);
  });

  it("is empty against a function that sends no list", () => {
    expect(accountInvoices({ balance_cents: 65000 })).toEqual([]);
  });
});

describe("initialSelection", () => {
  it("preselects the link's own invoice, at its full balance", () => {
    const quote = lindasQuote();
    expect(initialSelection(accountInvoices(quote), quote)).toEqual({ link: 65000 });
  });

  it("falls back to the first row when none is flagged as the link's", () => {
    const quote = lindasQuote({
      account_invoices: [{ invoice_id: "a", number: "A", balance_cents: 90000, is_link_invoice: false }],
    });
    expect(initialSelection(accountInvoices(quote), quote)).toEqual({ a: 65000 });
  });
});

describe("selectionError", () => {
  const invoices = accountInvoices(lindasQuote());

  it("passes a whole-balance selection", () => {
    expect(selectionError({ link: 65000, old: 1520000 }, invoices, 100)).toBeNull();
  });

  it("passes a partial against one invoice", () => {
    expect(selectionError({ link: 10000 }, invoices, 100)).toBeNull();
  });

  it("refuses more than an invoice owes, naming it", () => {
    expect(selectionError({ link: 65001 }, invoices, 100))
      .toBe("Invoice LLC0011-INV-2026-0023 only has $650.00 outstanding.");
  });

  it("refuses an empty basket and a sub-minimum total", () => {
    expect(selectionError({}, invoices, 100)).toBe("Choose at least one invoice to pay.");
    expect(selectionError({ link: 50 }, invoices, 100)).toBe("The smallest payment we can take is $1.00.");
  });

  it("names a row left blank mid-typing rather than dropping it", () => {
    expect(selectionError({ link: 0 }, invoices, 100)).toMatch(/Enter an amount for invoice/);
  });
});

describe("skippedOlderInvoice", () => {
  const invoices = accountInvoices(lindasQuote());

  it("names the older invoice being stepped over — quietly, not as a block", () => {
    expect(skippedOlderInvoice({ link: 65000 }, invoices)?.number).toBe("OLD");
  });

  it("says nothing when the oldest is included", () => {
    expect(skippedOlderInvoice({ old: 1520000, link: 65000 }, invoices)).toBeNull();
  });

  it("ignores a row ticked down to zero, which is not a payment", () => {
    expect(skippedOlderInvoice({ old: 0, link: 65000 }, invoices)?.number).toBe("OLD");
  });
});

describe("the payload and the totals", () => {
  it("totals only what is actually selected", () => {
    expect(selectionTotalCents({ link: 65000, old: 1520000 })).toBe(1585000);
    expect(selectionTotalCents({})).toBe(0);
  });

  it("sends invoice ids and cents, omitting rows at zero", () => {
    expect(allocationsPayload({ link: 65000, old: 0 }))
      .toEqual([{ invoice_id: "link", amount_cents: 65000 }]);
  });
});

describe("appliedInvoicesSentence", () => {
  it("names every invoice and the amount against it", () => {
    expect(appliedInvoicesSentence([
      { invoice_number: "A", amount_cents: 65000 },
      { invoice_number: "B", amount_cents: 85000 },
    ])).toBe("A ($650.00), B ($850.00)");
  });

  it("is empty rather than broken when there is nothing to say", () => {
    expect(appliedInvoicesSentence(null)).toBe("");
  });
});

describe("the amount field", () => {
  it("round-trips cents through the dollars text field", () => {
    expect(centsToInput(1585000)).toBe("15850.00");
    expect(inputToCents("15850.00")).toBe(1585000);
    expect(inputToCents("650")).toBe(65000);
  });

  it("reports NaN for what is not a number, so the caller can hold the row", () => {
    expect(Number.isNaN(inputToCents(""))).toBe(true);
    expect(Number.isNaN(inputToCents("abc"))).toBe(true);
  });
});
