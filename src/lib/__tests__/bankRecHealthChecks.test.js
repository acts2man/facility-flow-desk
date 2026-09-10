import { describe, it, expect } from "vitest";
import {
  runHealthChecks,
  CHECK_DEFS,
  referenceTokens,
  refMatchesToken,
  normRef,
} from "@/lib/bankRecHealthChecks";

// Minimal dataset builder — every check reads only the fields it needs.
function build(overrides = {}) {
  return {
    bankTransactions: [],
    payments: [],
    pnis: [],
    allocations: [],
    invoices: [],
    paymentMatches: [],
    facilityById: new Map(),
    residentById: new Map(),
    workerAdvCategoryIds: new Set(),
    ...overrides,
  };
}
const count = (res, id) => res.get(id).violations.length;

describe("referenceTokens / matching helpers", () => {
  it("keeps only mixed-alphanumeric tokens of length >= 8", () => {
    // pure digits (bank slip / check number) and short/word tokens are dropped;
    // Bill.com-style mixed refs are kept.
    const toks = referenceTokens("MOBILE DEPOSIT 214040427637 Mastercare 016UZWGBP10T792 ab12");
    expect(toks).toEqual(["016UZWGBP10T792"]);
  });

  it("matches a reference to a token by substring either direction", () => {
    expect(refMatchesToken(normRef("016UZWGBP10T792"), normRef("016UZWGBP10T792"))).toBe(true);
    expect(refMatchesToken(normRef("P26080402 - 3944280"), normRef("P260804023944280"))).toBe(true);
    expect(refMatchesToken(normRef("016LCGLGL1TS8HA"), normRef("026MVBRZZ1TS8H9"))).toBe(false);
  });
});

describe("checks 1 & 2 — double linking", () => {
  it("flags a payment tied to two deposits via the junction", () => {
    const res = runHealthChecks(build({
      payments: [{ id: "p1", llc_id: "LLC-1", bank_transaction_id: "b1" }],
      paymentMatches: [{ payment_id: "p1", bank_transaction_id: "b2" }],
    }));
    expect(count(res, "1")).toBe(1);
  });
  it("a single scalar link is not a violation", () => {
    const res = runHealthChecks(build({
      payments: [{ id: "p1", llc_id: "LLC-1", bank_transaction_id: "b1" }],
    }));
    expect(count(res, "1")).toBe(0);
    expect(res.get("1").scanned).toBe(1);
  });
});

describe("check 3 — sum integrity", () => {
  const deposit = { id: "b1", llc_id: "LLC-1", amount: 100, direction: "credit", status: "reconciled" };
  it("passes when linked rows sum to the deposit", () => {
    const res = runHealthChecks(build({
      bankTransactions: [deposit],
      payments: [{ id: "p1", llc_id: "LLC-1", amount: 60, bank_transaction_id: "b1" }],
      pnis: [{ id: "t1", llc_id: "LLC-1", amount: 40, bank_transaction_id: "b1" }],
    }));
    expect(count(res, "3")).toBe(0);
  });
  it("flags a > half-cent mismatch", () => {
    const res = runHealthChecks(build({
      bankTransactions: [deposit],
      payments: [{ id: "p1", llc_id: "LLC-1", amount: 60, bank_transaction_id: "b1" }],
    }));
    expect(count(res, "3")).toBe(1);
  });
});

describe("check 4 — flagged matched, no rows", () => {
  it("flags has_matched_payments with zero linked rows", () => {
    const res = runHealthChecks(build({
      bankTransactions: [{ id: "b1", llc_id: "LLC-1", amount: 100, direction: "credit", status: "reconciled", has_matched_payments: true }],
    }));
    expect(count(res, "4")).toBe(1);
  });
});

describe("check 5 — cross-company linked row", () => {
  it("flags a payment whose LLC differs from its deposit", () => {
    const res = runHealthChecks(build({
      bankTransactions: [{ id: "b1", llc_id: "LLC-1", amount: 50, direction: "credit", status: "reconciled" }],
      payments: [{ id: "p1", llc_id: "LLC-2", amount: 50, bank_transaction_id: "b1" }],
    }));
    expect(count(res, "5")).toBe(1);
  });
});

describe("check 6 — allocation facility on another LLC", () => {
  it("flags allocation whose facility LLC differs from the transaction LLC", () => {
    const res = runHealthChecks(build({
      bankTransactions: [{ id: "b1", llc_id: "LLC-1", amount: 50, direction: "debit", status: "coded" }],
      allocations: [{ id: "a1", bank_transaction_id: "b1", facility_id: "f9", amount: 50 }],
      facilityById: new Map([["f9", { llc_id: "LLC-2", name: "Other Home" }]]),
    }));
    expect(count(res, "6")).toBe(1);
  });
});

describe("check 7 — date plausibility, ranked by gap desc", () => {
  it("flags and ranks links more than 45 days apart", () => {
    const res = runHealthChecks(build({
      bankTransactions: [
        { id: "b1", llc_id: "LLC-1", amount: 10, direction: "credit", status: "reconciled", transaction_date: "2026-06-01" },
        { id: "b2", llc_id: "LLC-1", amount: 10, direction: "credit", status: "reconciled", transaction_date: "2026-06-01" },
      ],
      payments: [
        { id: "p1", llc_id: "LLC-1", amount: 10, bank_transaction_id: "b1", payment_date: "2026-01-01" }, // ~151d
        { id: "p2", llc_id: "LLC-1", amount: 10, bank_transaction_id: "b2", payment_date: "2026-04-01" }, // ~61d
      ],
    }));
    const v = res.get("7").violations;
    expect(v.length).toBe(2);
    expect(v[0].gap).toBeGreaterThan(v[1].gap); // biggest gap first
  });
});

describe("check 8 — crossed references, split by resident count", () => {
  const linkedRef = "026LCGLGL1TS8HA";
  const descRef = "026MVBRZZ1TS8H9";
  it("cosmetic when the crossed reference stays within ONE resident", () => {
    const res = runHealthChecks(build({
      bankTransactions: [{ id: "b1", llc_id: "LLC-1", amount: 100, direction: "credit", status: "reconciled", description: `Mastercare Bill.com ${descRef} R Peltier` }],
      payments: [{ id: "p1", llc_id: "LLC-1", amount: 100, bank_transaction_id: "b1", reference_number: linkedRef, resident_id: "r1" }],
    }));
    expect(count(res, "8_cosmetic")).toBe(1);
    expect(count(res, "8_real")).toBe(0);
  });
  it("real error when linked rows span more than one resident", () => {
    const res = runHealthChecks(build({
      bankTransactions: [{ id: "b1", llc_id: "LLC-1", amount: 100, direction: "credit", status: "reconciled", description: `Mastercare Bill.com ${descRef}` }],
      payments: [
        { id: "p1", llc_id: "LLC-1", amount: 60, bank_transaction_id: "b1", reference_number: linkedRef, resident_id: "r1" },
        { id: "p2", llc_id: "LLC-1", amount: 40, bank_transaction_id: "b1", reference_number: "015ABCDEF123456", resident_id: "r2" },
      ],
    }));
    expect(count(res, "8_real")).toBe(1);
    expect(count(res, "8_cosmetic")).toBe(0);
  });
  it("does not flag a matching reference, nor pure-numeric bank slip noise", () => {
    const res = runHealthChecks(build({
      bankTransactions: [
        { id: "b1", llc_id: "LLC-1", amount: 100, direction: "credit", status: "reconciled", description: `Bill.com ${linkedRef}` },
        { id: "b2", llc_id: "LLC-1", amount: 50, direction: "credit", status: "reconciled", description: "MOBILE DEPOSIT : REF NUMBER :214040427637" },
      ],
      payments: [
        { id: "p1", llc_id: "LLC-1", amount: 100, bank_transaction_id: "b1", reference_number: linkedRef, resident_id: "r1" },
        { id: "p2", llc_id: "LLC-1", amount: 50, bank_transaction_id: "b2", reference_number: "1425885", resident_id: "r2" },
      ],
    }));
    expect(count(res, "8_cosmetic")).toBe(0);
    expect(count(res, "8_real")).toBe(0);
  });
});

describe("checks 9 & 10 — state contradictions", () => {
  it("flags a transaction that is both coded and matched", () => {
    const res = runHealthChecks(build({
      bankTransactions: [{ id: "b1", llc_id: "LLC-1", amount: 50, direction: "debit", status: "coded" }],
      allocations: [{ id: "a1", bank_transaction_id: "b1", facility_id: "f1", amount: 50 }],
      payments: [{ id: "p1", llc_id: "LLC-1", amount: 50, bank_transaction_id: "b1" }],
      facilityById: new Map([["f1", { llc_id: "LLC-1" }]]),
    }));
    expect(count(res, "9")).toBe(1);
  });
  it("flags a coded transaction whose allocations don't sum to its amount", () => {
    const res = runHealthChecks(build({
      bankTransactions: [{ id: "b1", llc_id: "LLC-1", amount: 50, direction: "debit", status: "coded" }],
      allocations: [{ id: "a1", bank_transaction_id: "b1", facility_id: "f1", amount: 30 }],
      facilityById: new Map([["f1", { llc_id: "LLC-1" }]]),
    }));
    expect(count(res, "10")).toBe(1);
  });
});

describe("checks 11 & 12 — PNI completeness", () => {
  it("flags null llc and null resident on live PNI rows", () => {
    const res = runHealthChecks(build({
      pnis: [
        { id: "t1", llc_id: null, resident_id: "r1", amount: 5 },
        { id: "t2", llc_id: "LLC-1", resident_id: null, amount: 5 },
      ],
    }));
    expect(count(res, "11")).toBe(1);
    expect(count(res, "12")).toBe(1);
  });
});

describe("checks 13 & 14 — invoice integrity", () => {
  it("check 13 subtracts credits and write-offs (extends the literal spec)", () => {
    const res = runHealthChecks(build({
      invoices: [
        // balance 20 == 100 - 50 paid - 20 credits - 10 write-offs → clean
        { id: "i1", llc_id: "LLC-1", total: 100, amount_paid: 50, credits_applied: 20, write_offs_applied: 10, balance: 20 },
        // balance should be 30, stored 99 → violation
        { id: "i2", llc_id: "LLC-1", total: 100, amount_paid: 70, credits_applied: 0, write_offs_applied: 0, balance: 99 },
      ],
    }));
    expect(count(res, "13")).toBe(1);
  });
  it("check 14 compares amount_paid to the sum of non-deleted payments", () => {
    const res = runHealthChecks(build({
      invoices: [{ id: "i1", llc_id: "LLC-1", total: 100, amount_paid: 100, balance: 0 }],
      payments: [{ id: "p1", llc_id: "LLC-1", invoice_id: "i1", amount: 60 }], // sum 60 ≠ 100
    }));
    expect(count(res, "14")).toBe(1);
  });
});

describe("check 15 — payment linked to a non-reconciled transaction", () => {
  it("flags it", () => {
    const res = runHealthChecks(build({
      bankTransactions: [{ id: "b1", llc_id: "LLC-1", status: "coded", direction: "debit" }],
      payments: [{ id: "p1", llc_id: "LLC-1", amount: 10, bank_transaction_id: "b1" }],
    }));
    expect(count(res, "15")).toBe(1);
  });
});

describe("check 16 — worker advance without staff", () => {
  it("flags a category-150 allocation with null staff, and reports scanned=0 when none exist", () => {
    const withAdv = runHealthChecks(build({
      bankTransactions: [{ id: "b1", llc_id: "LLC-1", status: "coded", direction: "debit" }],
      allocations: [{ id: "a1", bank_transaction_id: "b1", facility_id: "f1", expense_category_id: "cat150", staff_id: null, amount: 100 }],
      facilityById: new Map([["f1", { llc_id: "LLC-1" }]]),
      workerAdvCategoryIds: new Set(["cat150"]),
    }));
    expect(count(withAdv, "16")).toBe(1);

    const none = runHealthChecks(build({ workerAdvCategoryIds: new Set(["cat150"]) }));
    expect(none.get("16").scanned).toBe(0); // "queried nothing" is visible
  });
});

describe("LLC scoping", () => {
  it("restricts checks to the selected LLC", () => {
    const data = build({
      invoices: [
        { id: "i1", llc_id: "LLC-1", total: 100, amount_paid: 70, balance: 99 }, // violation
        { id: "i2", llc_id: "LLC-2", total: 100, amount_paid: 70, balance: 99 }, // violation
      ],
    });
    expect(count(runHealthChecks(data), "13")).toBe(2);
    expect(count(runHealthChecks(data, { scopeSet: new Set(["LLC-1"]) }), "13")).toBe(1);
  });
});

describe("CHECK_DEFS", () => {
  it("every def has a result and every result has a def", () => {
    const res = runHealthChecks(build());
    for (const def of CHECK_DEFS) expect(res.has(def.id)).toBe(true);
    expect(res.size).toBe(CHECK_DEFS.length);
  });
});
