import { describe, it, expect } from "vitest";
import { formatMonthList, buildPayoutPaymentRows } from "@/lib/bedLeasePayoutPaymentRows";
import { monthIndexOf } from "@/lib/bedLeasePayoutsDue";

const NAMES = { "res-1": "Edward Harrison", "res-2": "Ada Lovelace" };
const residentNameFor = (id) => NAMES[id] || `Resident ${String(id).slice(0, 8)}`;

const idx = (m) => monthIndexOf(m);

function payment(over = {}) {
  return {
    id: "pay-1",
    facility_id: "fac-1",
    amount: 6000,
    send_date: "2026-06-03",
    status: "paid",
    counts: true,
    memo: "Check 1042",
    notes: "",
    ...over,
  };
}
function obligation(over = {}) {
  return {
    id: "ob-1",
    resident_id: "res-1",
    facility_id: "fac-1",
    service_month: "2026-04-01",
    amount_owed: 3000,
    status: "paid",
    payout_payment_id: "pay-1",
    ...over,
  };
}

describe("formatMonthList", () => {
  it("prints the year once for months sharing it", () => {
    expect(formatMonthList([idx("2026-04-01"), idx("2026-05-01")])).toBe("Apr, May 2026");
  });

  it("keeps a year on each side of a year boundary", () => {
    expect(formatMonthList([idx("2026-01-01"), idx("2025-12-01")])).toBe("Dec 2025, Jan 2026");
  });

  it("sorts and de-dupes regardless of input order", () => {
    expect(formatMonthList([idx("2026-05-01"), idx("2026-04-01"), idx("2026-05-01")]))
      .toBe("Apr, May 2026");
  });

  it("renders a single month with its year", () => {
    expect(formatMonthList([idx("2026-07-01")])).toBe("Jul 2026");
  });

  it("falls back to an em dash when empty or all-null", () => {
    expect(formatMonthList([])).toBe("—");
    expect(formatMonthList([null, undefined])).toBe("—");
    expect(formatMonthList(undefined)).toBe("—");
  });
});

describe("buildPayoutPaymentRows", () => {
  it("derives resident and months from the linked obligations", () => {
    const rows = buildPayoutPaymentRows(
      [payment()],
      [
        obligation({ id: "ob-1", service_month: "2026-05-01" }),
        obligation({ id: "ob-2", service_month: "2026-04-01" }),
      ],
      { residentNameFor },
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      sendDate: "2026-06-03",
      residentLabel: "Edward Harrison",
      monthsLabel: "Apr, May 2026",
      amount: 6000,
      status: "paid",
      hasObligations: true,
      obligationCount: 2,
    });
  });

  it("ignores obligations linked to a different payment", () => {
    const rows = buildPayoutPaymentRows(
      [payment()],
      [
        obligation({ id: "ob-1", service_month: "2026-04-01" }),
        obligation({ id: "ob-9", service_month: "2026-09-01", payout_payment_id: "pay-other" }),
      ],
      { residentNameFor },
    );
    expect(rows[0].monthsLabel).toBe("Apr 2026");
  });

  it("falls back to the memo when no obligations are linked", () => {
    const rows = buildPayoutPaymentRows(
      [payment({ memo: "Legacy check 88" })],
      [obligation({ payout_payment_id: null })],
      { residentNameFor },
    );
    expect(rows[0].hasObligations).toBe(false);
    expect(rows[0].memo).toBe("Legacy check 88");
    expect(rows[0].residentLabel).toBe("—");
    expect(rows[0].monthsLabel).toBe("—");
  });

  it("names every resident when one payment spans more than one", () => {
    const rows = buildPayoutPaymentRows(
      [payment()],
      [
        obligation({ id: "ob-1", resident_id: "res-1" }),
        obligation({ id: "ob-2", resident_id: "res-2" }),
      ],
      { residentNameFor },
    );
    expect(rows[0].residentLabel).toBe("Ada Lovelace +1 more");
    expect(rows[0].residentTitle).toBe("Ada Lovelace, Edward Harrison");
  });

  it("sorts by send_date descending with blank dates last", () => {
    const rows = buildPayoutPaymentRows(
      [
        payment({ id: "a", send_date: "2026-04-01" }),
        payment({ id: "b", send_date: "" }),
        payment({ id: "c", send_date: "2026-06-01" }),
      ],
      [],
      { residentNameFor },
    );
    expect(rows.map(r => r.id)).toEqual(["c", "a", "b"]);
  });

  it("carries counts through so refunds/voids can be dimmed, and nets nothing itself", () => {
    const rows = buildPayoutPaymentRows(
      [payment({ counts: false, status: "refund", amount: -3000 })],
      [obligation()],
      { residentNameFor },
    );
    expect(rows[0].counts).toBe(false);
    expect(rows[0].amount).toBe(-3000);
    expect(rows[0].status).toBe("refund");
  });

  it("tolerates missing inputs", () => {
    expect(buildPayoutPaymentRows(undefined, undefined)).toEqual([]);
    const rows = buildPayoutPaymentRows([{ id: "p" }], [], {});
    expect(rows[0]).toMatchObject({ amount: 0, residentLabel: "—", monthsLabel: "—", memo: "" });
  });
});
