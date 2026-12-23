import { describe, it, expect } from "vitest";
import {
  CASCADE_SAME_MONEY_NOTE,
  cascadeFromLabel,
  cascadeParentIds,
  cascadeToSummary,
  groupCascadeChildren,
  isCascadedRow,
  paymentAnchorHref,
  paymentAnchorId,
  shortPaymentDate,
} from "@/lib/paymentCascade";

describe("shortPaymentDate", () => {
  it("reads the calendar date off the string, with no timezone shift", () => {
    // new Date("2026-10-03") is UTC midnight and renders as Oct 2 in Pacific.
    expect(shortPaymentDate("2026-10-03")).toBe("Oct 3");
    expect(shortPaymentDate("2026-01-01")).toBe("Jan 1");
    expect(shortPaymentDate("2026-12-31")).toBe("Dec 31");
  });

  it("tolerates a timestamp and echoes anything unparseable", () => {
    expect(shortPaymentDate("2026-10-03T18:00:00Z")).toBe("Oct 3");
    expect(shortPaymentDate("")).toBeNull();
    expect(shortPaymentDate("not a date")).toBe("not a date");
  });
});

describe("isCascadedRow", () => {
  it("is the presence of cascaded_from_payment_id and nothing else", () => {
    expect(isCascadedRow({ cascaded_from_payment_id: "abc" })).toBe(true);
    expect(isCascadedRow({ cascaded_from_payment_id: null })).toBe(false);
    expect(isCascadedRow(null)).toBe(false);
  });
});

describe("cascadeFromLabel", () => {
  it("names the payment by its date, never by the parent row's amount", () => {
    // Since 20261216104500 the parent row keeps only what stayed on its own
    // invoice, so its amount is not the amount received.
    expect(cascadeFromLabel({ amount: 600, payment_date: "2026-10-03" }))
      .toBe("Applied from the payment received on Oct 3");
    expect(cascadeFromLabel({ amount: 600 })).toBe("Applied from the payment received earlier");
  });

  it("claims no figure it does not have", () => {
    expect(cascadeFromLabel(null)).toBe("Applied from an earlier payment");
  });
});

describe("cascadeToSummary", () => {
  it("totals the remainder and counts the invoices it landed on", () => {
    const s = cascadeToSummary([
      { id: "a", amount: 50 },
      { id: "b", amount: 25.5 },
    ]);
    expect(s.count).toBe(2);
    expect(s.total).toBe(75.5);
    expect(s.text).toBe("$75.50 more from this payment was applied to 2 older invoices");
  });

  it("uses the singular for one invoice", () => {
    expect(cascadeToSummary([{ id: "a", amount: 50 }]).text)
      .toBe("$50.00 more from this payment was applied to 1 older invoice");
  });

  it("ignores voided cascade rows — that money went nowhere", () => {
    expect(cascadeToSummary([{ id: "a", amount: 50, is_soft_deleted: true }])).toBeNull();
  });

  it("is null when nothing cascaded", () => {
    expect(cascadeToSummary([])).toBeNull();
    expect(cascadeToSummary(undefined)).toBeNull();
  });
});

describe("groupCascadeChildren / cascadeParentIds", () => {
  const rows = [
    { id: "p1", cascaded_from_payment_id: null },
    { id: "c1", cascaded_from_payment_id: "p1", amount: 50 },
    { id: "c2", cascaded_from_payment_id: "p1", amount: 25 },
    { id: "c3", cascaded_from_payment_id: "p9", amount: 10, is_soft_deleted: true },
  ];

  it("indexes children under the payment they came from", () => {
    const g = groupCascadeChildren(rows);
    expect(g.p1.map((r) => r.id)).toEqual(["c1", "c2"]);
    expect(g.p9).toBeUndefined();
  });

  it("lists the distinct parents referenced", () => {
    expect(cascadeParentIds(rows).sort()).toEqual(["p1", "p9"]);
  });
});

describe("anchors", () => {
  it("gives every payment a stable id both directions can link to", () => {
    expect(paymentAnchorId("abc")).toBe("payment-abc");
    expect(paymentAnchorHref("res-1", "pay-1")).toBe("/residents/res-1?tab=billing#payment-pay-1");
    expect(paymentAnchorHref(null, "pay-1")).toBeNull();
  });
});

describe("the deposit warning", () => {
  it("says one deposit, not two payments", () => {
    expect(CASCADE_SAME_MONEY_NOTE).toMatch(/not an additional payment received/);
  });
});
