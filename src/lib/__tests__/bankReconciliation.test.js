import { describe, it, expect } from "vitest";
import {
  computeActivity,
  computeReconciliation,
  filterByDateRange,
  monthBounds,
  detectGap,
  fixVarianceGuidance,
  duplicateGroups,
  batchSummary,
  monthlyRollups,
  carryForwardOpening,
  isDispositioned,
} from "@/lib/bankReconciliation";

// The verify case from the build request: LLC-0002 / 2026-06.
//   23 coded debits   = $9,940.40  (withdrawals)
//    9 reconciled credits = $36,138.65
//    1 pending credit  = $1,064.65
//   deposits = $37,203.30, withdrawals = $9,940.40, total = $47,143.70
function llc0002June() {
  const txns = [];
  // 23 coded debits summing to exactly $9,940.40 (22 × 400.00 + 1 × 1140.40).
  for (let i = 0; i < 23; i++) {
    txns.push({
      id: `d${i}`,
      bank_account_id: "acct",
      transaction_date: `2026-06-${String((i % 26) + 1).padStart(2, "0")}`,
      amount: i === 22 ? 1140.4 : 400,
      direction: "debit",
      status: "coded",
      statement_month: "2026-06",
      description: `debit ${i}`,
    });
  }
  // 9 reconciled credits summing to exactly $36,138.65 (8 × 4000.00 + 1 × 4138.65).
  for (let i = 0; i < 9; i++) {
    txns.push({
      id: `c${i}`,
      bank_account_id: "acct",
      transaction_date: `2026-06-${String((i % 26) + 1).padStart(2, "0")}`,
      amount: i === 8 ? 4138.65 : 4000,
      direction: "credit",
      status: "reconciled",
      statement_month: "2026-06",
      has_matched_payments: true,
      description: `credit ${i}`,
    });
  }
  txns.push({
    id: "cp",
    bank_account_id: "acct",
    transaction_date: "2026-06-26",
    amount: 1064.65,
    direction: "credit",
    status: "pending_coding",
    statement_month: "2026-06",
    description: "pending credit",
  });
  return txns;
}

describe("computeActivity", () => {
  it("sums deposits and withdrawals by direction, and counts dispositioned rows", () => {
    const a = computeActivity(llc0002June());
    expect(a.deposits).toBe(37203.3);
    expect(a.withdrawals).toBe(9940.4);
    expect(a.net).toBe(27262.9);
    expect(a.txCount).toBe(33);
    expect(a.dispositionedCount).toBe(32); // 23 coded + 9 reconciled
    expect(a.undispositionedCount).toBe(1);
    expect(a.allDispositioned).toBe(false);
  });

  it("uses |amount| so a stray sign can't flip a deposit into a withdrawal", () => {
    const a = computeActivity([
      { direction: "credit", amount: -100, status: "reconciled", transaction_date: "2026-06-01" },
      { direction: "debit", amount: -40, status: "coded", transaction_date: "2026-06-02" },
    ]);
    expect(a.deposits).toBe(100);
    expect(a.withdrawals).toBe(40);
  });
});

describe("computeReconciliation", () => {
  it("returns null derived figures while balances are not yet entered (never 0)", () => {
    const r = computeReconciliation({ transactions: llc0002June(), opening: null, closing: null });
    expect(r.opening).toBeNull();
    expect(r.calculatedClosing).toBeNull();
    expect(r.variance).toBeNull();
    expect(r.balanced).toBe(false);
    expect(r.monthClosed).toBe(false);
    // dispositioned figure is independent of balances
    expect(r.dispositionedCount).toBe(32);
    expect(r.txCount).toBe(33);
  });

  it("computes calculated closing from opening + net once opening is entered", () => {
    const r = computeReconciliation({ transactions: llc0002June(), opening: 10000, closing: null });
    expect(r.calculatedClosing).toBe(37262.9); // 10000 + 27262.90
    expect(r.variance).toBeNull(); // statement closing still missing
  });

  it("ties out (variance 0) but stays OPEN while a row is uncoded", () => {
    const r = computeReconciliation({
      transactions: llc0002June(),
      opening: 10000,
      closing: 37262.9,
    });
    expect(r.variance).toBe(0);
    expect(r.balanced).toBe(true);
    expect(r.monthClosed).toBe(false); // 1 pending credit still undispositioned
  });

  it("is CLOSED only when it ties out AND every row is dispositioned", () => {
    const txns = llc0002June().map((t) =>
      t.status === "pending_coding" ? { ...t, status: "coded" } : t
    );
    const r = computeReconciliation({ transactions: txns, opening: 10000, closing: 37262.9 });
    expect(r.balanced).toBe(true);
    expect(r.allDispositioned).toBe(true);
    expect(r.monthClosed).toBe(true);
  });

  it("variance = statement − calculated (bank higher = positive)", () => {
    const r = computeReconciliation({ transactions: llc0002June(), opening: 10000, closing: 37300 });
    expect(r.variance).toBe(37.1); // 37300 − 37262.90
  });
});

describe("filterByDateRange", () => {
  it("filters inclusively by ISO date (lexical = calendar)", () => {
    const txns = llc0002June();
    const within = filterByDateRange(txns, "2026-06-01", "2026-06-10");
    expect(within.every((t) => t.transaction_date <= "2026-06-10")).toBe(true);
    expect(within.length).toBeLessThan(txns.length);
  });
});

describe("monthBounds", () => {
  it("returns first and last calendar day", () => {
    expect(monthBounds("2026-06")).toEqual({ start: "2026-06-01", end: "2026-06-30" });
    expect(monthBounds("2026-02")).toEqual({ start: "2026-02-01", end: "2026-02-28" });
    expect(monthBounds("2024-02")).toEqual({ start: "2024-02-01", end: "2024-02-29" });
    expect(monthBounds("bad")).toBeNull();
  });
});

describe("detectGap", () => {
  it("flags days uncovered at the end of the period", () => {
    const g = detectGap({
      firstTxDate: "2026-06-01",
      lastTxDate: "2026-06-26",
      periodStart: "2026-06-01",
      periodEnd: "2026-06-30",
    });
    expect(g.hasGap).toBe(true);
    expect(g.endGapDays).toBe(4);
    expect(g.startGapDays).toBe(0);
    expect(g.message).toContain("verify");
  });

  it("reports full coverage with no gap", () => {
    const g = detectGap({
      firstTxDate: "2026-06-01",
      lastTxDate: "2026-06-30",
      periodStart: "2026-06-01",
      periodEnd: "2026-06-30",
    });
    expect(g.hasGap).toBe(false);
    expect(g.coversFull).toBe(true);
  });
});

describe("fixVarianceGuidance", () => {
  it("positive variance → missing transaction + can add + warns against re-import", () => {
    const g = fixVarianceGuidance(120.5);
    expect(g[0].type).toBe("missing_transaction");
    expect(g[0].canAddTransaction).toBe(true);
    expect(g[0].text).toMatch(/re-import/i);
    expect(g.some((x) => x.type === "wrong_opening")).toBe(true);
  });

  it("negative variance → duplicate import, no add button", () => {
    const g = fixVarianceGuidance(-75);
    expect(g[0].type).toBe("duplicate_import");
    expect(g[0].canAddTransaction).toBe(false);
  });

  it("zero variance → no guidance", () => {
    expect(fixVarianceGuidance(0)).toEqual([]);
    expect(fixVarianceGuidance(null)).toEqual([]);
  });
});

describe("duplicateGroups", () => {
  it("groups identical rows and shows each group's coded/matched state; ignores singletons", () => {
    const txns = [
      { id: "1", bank_account_id: "a", transaction_date: "2026-06-01", amount: 500, direction: "credit", description: "MASTERCARE ACH", status: "reconciled", has_matched_payments: true },
      { id: "2", bank_account_id: "a", transaction_date: "2026-06-01", amount: 500, direction: "credit", description: "MasterCare  ACH", status: "pending_coding" },
      { id: "3", bank_account_id: "a", transaction_date: "2026-06-02", amount: 12, direction: "debit", description: "coffee", status: "coded" },
    ];
    const groups = duplicateGroups(txns);
    expect(groups).toHaveLength(1);
    expect(groups[0].count).toBe(2);
    expect(groups[0].dispositionedCount).toBe(1);
    expect(groups[0].matchedCount).toBe(1);
  });

  it("carries the human-readable fields off the bank_transaction row", () => {
    const txns = [
      { id: "1", bank_account_id: "a", transaction_date: "2026-03-05", amount: 8000, direction: "debit", description: "INVESTMENT", status: "coded", check_number: "1042", vendor_name: "Sacramento Senior Care", import_batch_id: "batch-A", facility_id: "fac31", external_id: "ext-1" },
      { id: "2", bank_account_id: "a", transaction_date: "2026-03-05", amount: 8000, direction: "debit", description: "INVESTMENT", status: "coded", check_number: "1043", vendor_name: "Sacramento Senior Care", import_batch_id: "batch-B", facility_id: "fac31" },
    ];
    const [g] = duplicateGroups(txns);
    expect(g.rows.map((r) => r.check_number)).toEqual(["1042", "1043"]);
    expect(g.rows[0].vendor_name).toBe("Sacramento Senior Care");
    expect(g.rows[0].facility_id).toBe("fac31");
    expect(g.rows[0].external_id).toBe("ext-1");
    expect(g.rows[1].external_id).toBeNull();
  });

  it("flags a group whose rows span DIFFERENT import batches (repeated entry), and one that shares ONE batch (double-loaded file)", () => {
    // The live 5× $8,000 INVESTMENT case: every row a different batch.
    const different = Array.from({ length: 5 }, (_, i) => ({
      id: `x${i}`, bank_account_id: "a", transaction_date: "2026-03-05", amount: 8000,
      direction: "debit", description: "INVESTMENT", status: "coded", import_batch_id: `batch-${i}`,
    }));
    const [gDiff] = duplicateGroups(different);
    expect(gDiff.multiBatch).toBe(true);
    expect(gDiff.distinctSourceCount).toBe(5);
    expect(gDiff.batchIds).toHaveLength(5);
    expect(gDiff.hasManualEntry).toBe(false);

    // Same file loaded twice: both rows share one batch.
    const same = [
      { id: "s1", bank_account_id: "a", transaction_date: "2026-05-01", amount: 100, direction: "debit", description: "rent", status: "coded", import_batch_id: "batch-Z" },
      { id: "s2", bank_account_id: "a", transaction_date: "2026-05-01", amount: 100, direction: "debit", description: "rent", status: "coded", import_batch_id: "batch-Z" },
    ];
    const [gSame] = duplicateGroups(same);
    expect(gSame.multiBatch).toBe(false);
    expect(gSame.distinctSourceCount).toBe(1);
    expect(gSame.hasManualEntry).toBe(false);
  });
});

describe("batchSummary", () => {
  it("counts a hand-entered row (no batch) as its own source", () => {
    const s = batchSummary([
      { import_batch_id: "batch-1" },
      { import_batch_id: null },
    ]);
    expect(s.batchIds).toEqual(["batch-1"]);
    expect(s.hasManualEntry).toBe(true);
    expect(s.distinctSourceCount).toBe(2);
    expect(s.multiBatch).toBe(true);
  });

  it("de-dupes repeated batch ids and preserves first-seen order", () => {
    const s = batchSummary([
      { import_batch_id: "b2" },
      { import_batch_id: "b1" },
      { import_batch_id: "b2" },
    ]);
    expect(s.batchIds).toEqual(["b2", "b1"]);
    expect(s.distinctSourceCount).toBe(2);
    expect(s.multiBatch).toBe(true);
  });
});

describe("monthlyRollups + carryForwardOpening", () => {
  it("joins balances by month and computes per-month reconciliation", () => {
    const txns = llc0002June();
    const balances = [
      { statement_month: "2026-06", period_start: "2026-06-01", period_end: "2026-06-30", opening_balance: 10000, closing_balance: 37262.9 },
    ];
    const rows = monthlyRollups(txns, balances);
    expect(rows).toHaveLength(1);
    expect(rows[0].month).toBe("2026-06");
    expect(rows[0].deposits).toBe(37203.3);
    expect(rows[0].variance).toBe(0);
    expect(rows[0].monthClosed).toBe(false); // 1 uncoded
    expect(rows[0].gap.endGapDays).toBe(4); // last tx 2026-06-26
  });

  it("keeps a month that has a balance entered but no transactions yet", () => {
    const rows = monthlyRollups([], [
      { statement_month: "2026-07", period_start: "2026-07-01", period_end: "2026-07-31", opening_balance: 5, closing_balance: 5 },
    ]);
    expect(rows.map((r) => r.month)).toContain("2026-07");
  });

  it("carries forward the prior month's closing balance", () => {
    const balances = [
      { statement_month: "2026-05", closing_balance: 8000 },
      { statement_month: "2026-04", closing_balance: 7000 },
    ];
    expect(carryForwardOpening("2026-06", balances)).toEqual({ value: 8000, fromMonth: "2026-05" });
    expect(carryForwardOpening("2026-04", balances)).toBeNull(); // nothing earlier
  });

  it("skips a prior month whose closing balance is not yet entered", () => {
    const balances = [
      { statement_month: "2026-05", closing_balance: null },
      { statement_month: "2026-04", closing_balance: 7000 },
    ];
    expect(carryForwardOpening("2026-06", balances)).toEqual({ value: 7000, fromMonth: "2026-04" });
  });
});

describe("isDispositioned", () => {
  it("treats coded and reconciled as dispositioned, nothing else", () => {
    expect(isDispositioned({ status: "coded" })).toBe(true);
    expect(isDispositioned({ status: "reconciled" })).toBe(true);
    expect(isDispositioned({ status: "pending_coding" })).toBe(false);
  });
});
