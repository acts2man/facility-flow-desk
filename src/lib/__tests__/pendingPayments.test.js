import { describe, it, expect } from "vitest";
import { sumPendingCareCents, paySummary, PENDING_CLEARING_NOTE } from "@/lib/pendingPayments";

describe("sumPendingCareCents", () => {
  it("sums the care cents of the rows it is given", () => {
    expect(sumPendingCareCents([
      { care_amount_cents: 100 },
      { care_amount_cents: 2500 },
    ])).toBe(2600);
  });

  it("is 0 for no rows, a non-array, or unusable amounts", () => {
    expect(sumPendingCareCents([])).toBe(0);
    expect(sumPendingCareCents(null)).toBe(0);
    expect(sumPendingCareCents(undefined)).toBe(0);
    expect(sumPendingCareCents([{ care_amount_cents: null }, { }])).toBe(0);
  });

  it("ignores the fee — only care money would ever reduce the balance", () => {
    expect(sumPendingCareCents([{ care_amount_cents: 100, fee_cents: 1 }])).toBe(100);
  });
});

describe("paySummary", () => {
  // The live case this build exists for: $1.00 pending against $1,024.20.
  it("splits balance into pending and remaining", () => {
    expect(paySummary({ balance_cents: 102420, pending_cents: 100, remaining_cents: 102320 }))
      .toEqual({ balanceCents: 102420, pendingCents: 100, remainingCents: 102320 });
  });

  it("leaves the balance alone and reports nothing pending when nothing is", () => {
    expect(paySummary({ balance_cents: 102420, pending_cents: 0, remaining_cents: 102420 }))
      .toEqual({ balanceCents: 102420, pendingCents: 0, remainingCents: 102420 });
  });

  // A page published through Lovable can be live before pay-portal is deployed
  // by CLI. Missing fields must degrade to today's behaviour, not to NaN.
  it("degrades to 'nothing pending' against a pay-portal that predates the fields", () => {
    expect(paySummary({ balance_cents: 102420 }))
      .toEqual({ balanceCents: 102420, pendingCents: 0, remainingCents: 102420 });
  });

  it("recomputes remaining when the server did not send one", () => {
    expect(paySummary({ balance_cents: 102420, pending_cents: 100 }).remainingCents).toBe(102320);
  });

  it("never goes negative and never exceeds the balance", () => {
    expect(paySummary({ balance_cents: 500, pending_cents: 900, remaining_cents: -400 }))
      .toEqual({ balanceCents: 500, pendingCents: 500, remainingCents: 0 });
    expect(paySummary({ balance_cents: 500, pending_cents: 100, remaining_cents: 9999 }).remainingCents).toBe(500);
  });

  it("treats garbage as zero rather than propagating NaN", () => {
    expect(paySummary({ balance_cents: 1000, pending_cents: "oops", remaining_cents: "oops" }))
      .toEqual({ balanceCents: 1000, pendingCents: 0, remainingCents: 1000 });
    expect(paySummary(null)).toEqual({ balanceCents: 0, pendingCents: 0, remainingCents: 0 });
  });
});

describe("PENDING_CLEARING_NOTE", () => {
  it("names the 3-5 business day window both screens quote", () => {
    expect(PENDING_CLEARING_NOTE).toContain("3–5 business days");
  });
});
