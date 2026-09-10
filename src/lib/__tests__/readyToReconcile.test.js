import { describe, it, expect, vi } from "vitest";
import {
  buildReconcileCards,
  rankReconcileCards,
  bestReconcileCard,
  bestReconcileCardByScore,
  unambiguousReconcileCard,
  UNAMBIGUOUS_NEAR_DAYS,
  UNAMBIGUOUS_CLEAR_DAYS,
} from "@/lib/reconcileGrouping";
import {
  planReadyToReconcile,
  evaluateDepositMatch,
  scopedReconcileCards,
  summarizeSelection,
  compareReadyItems,
  runReadyToReconcileBatch,
  BATCH_REASONS,
  planBalancedClusters,
  evaluateBalancedCluster,
  pairClusterSides,
  referenceTokens,
  clusterCards,
  readyItemId,
  countReadyDeposits,
  CLUSTER_PAIRING,
  REFERENCE_TOKEN_MIN,
  NON_DISTINGUISHING_REFERENCES,
  isUsableReference,
} from "@/lib/readyToReconcile";

// ── Fixtures ────────────────────────────────────────────────────────────────

const GH = "LLC-0003"; // Golden Heritage

const pay = (over = {}) => ({
  id: "p",
  amount: 100,
  payment_date: "2026-07-27",
  reference_number: null,
  check_group_id: null,
  llc_id: GH,
  resident_id: "r1",
  is_soft_deleted: false,
  cash_not_deposited: false,
  bank_transaction_id: null,
  ...over,
});

const pni = (over = {}) => ({
  id: "t",
  amount: 50,
  transaction_date: "2026-07-27",
  txn_type: "deposit",
  llc_id: GH,
  resident_id: "r2",
  bank_transaction_id: null,
  written_off_at: null,
  voided_at: null,
  deleted_at: null,
  cash_not_deposited: false,
  ...over,
});

const dep = (over = {}) => ({
  id: "d",
  amount: 571.5,
  transaction_date: "2026-07-27",
  llc_id: GH,
  direction: "credit",
  status: "pending_coding",
  has_matched_payments: false,
  check_number: null,
  description: "MOBILE DEPOSIT",
  ...over,
});

// The observed live case: deposit $571.50 on 2026-07-27 (Golden Heritage), the
// correct same-day card (ref 125) and a 17-day-early card at the same amount
// (ref 123).
const LIVE_571 = {
  deposit: dep({ id: "d-571", amount: 571.5, transaction_date: "2026-07-27" }),
  sameDay: pay({ id: "p-125", amount: 571.5, payment_date: "2026-07-27", reference_number: "125" }),
  early17: pay({ id: "p-123", amount: 571.5, payment_date: "2026-07-10", reference_number: "123" }),
};

function rankFor(deposit, payments = [], pniTransactions = []) {
  return rankReconcileCards(buildReconcileCards({ payments, pniTransactions }), deposit);
}

// ── The rule ────────────────────────────────────────────────────────────────

describe("unambiguousReconcileCard — the rule", () => {
  it("qualifies the live $571.50 case with the same-day card (and the score route did NOT)", () => {
    const ranked = rankFor(LIVE_571.deposit, [LIVE_571.sameDay, LIVE_571.early17]);
    // Sanity on the observed scores: ~120 vs ~83, a 37-point gap.
    const byKey = Object.fromEntries(ranked.map(r => [r.card.key, r.score]));
    expect(byKey["payment:p-125"]).toBe(120);
    expect(byKey["payment:p-123"]).toBe(83);
    expect(byKey["payment:p-125"] - byKey["payment:p-123"]).toBeLessThanOrEqual(40);

    expect(bestReconcileCardByScore(ranked)).toBeNull();               // old route: no callout
    expect(unambiguousReconcileCard(ranked)?.card.key).toBe("payment:p-125");
    expect(bestReconcileCard(ranked)?.card.key).toBe("payment:p-125"); // new additional route
  });

  it("does NOT qualify two exact cards 3 days apart (a real tie)", () => {
    const d = dep({ transaction_date: "2026-07-27" });
    const ranked = rankFor(d, [
      pay({ id: "a", amount: 571.5, payment_date: "2026-07-27" }),
      pay({ id: "b", amount: 571.5, payment_date: "2026-07-24" }), // 3 days: inside the 13-day tie zone
    ]);
    expect(unambiguousReconcileCard(ranked)).toBeNull();
    expect(bestReconcileCard(ranked)).toBeNull();
  });

  it("is not blocked by a same-amount card 15 days away", () => {
    const d = dep({ transaction_date: "2026-07-27" });
    const ranked = rankFor(d, [
      pay({ id: "a", amount: 571.5, payment_date: "2026-07-26" }), // 1 day
      pay({ id: "b", amount: 571.5, payment_date: "2026-07-12" }), // 15 days
    ]);
    expect(unambiguousReconcileCard(ranked)?.card.key).toBe("payment:a");
  });

  it("is blocked by a same-amount card exactly 13 days away, and clear at exactly 14", () => {
    const d = dep({ transaction_date: "2026-07-27" });
    const at13 = rankFor(d, [
      pay({ id: "a", amount: 571.5, payment_date: "2026-07-27" }),
      pay({ id: "b", amount: 571.5, payment_date: "2026-07-14" }),
    ]);
    expect(unambiguousReconcileCard(at13)).toBeNull();
    const at14 = rankFor(d, [
      pay({ id: "a", amount: 571.5, payment_date: "2026-07-27" }),
      pay({ id: "b", amount: 571.5, payment_date: "2026-07-13" }),
    ]);
    expect(unambiguousReconcileCard(at14)?.card.key).toBe("payment:a");
    expect(UNAMBIGUOUS_CLEAR_DAYS).toBe(14);
  });

  it("accepts a gap of exactly 2 days, in either direction, and rejects 3", () => {
    const d = dep({ transaction_date: "2026-07-27" });
    expect(unambiguousReconcileCard(rankFor(d, [pay({ id: "a", amount: 571.5, payment_date: "2026-07-25" })]))?.card.key).toBe("payment:a");
    expect(unambiguousReconcileCard(rankFor(d, [pay({ id: "a", amount: 571.5, payment_date: "2026-07-29" })]))?.card.key).toBe("payment:a");
    expect(unambiguousReconcileCard(rankFor(d, [pay({ id: "a", amount: 571.5, payment_date: "2026-07-30" })]))).toBeNull();
    expect(UNAMBIGUOUS_NEAR_DAYS).toBe(2);
  });

  it("never qualifies a card flagged periodMismatch, but that card still blocks as a competitor", () => {
    const d = dep({ transaction_date: "2026-07-27" });
    const ranked = rankFor(d, [pay({ id: "a", amount: 571.5, payment_date: "2026-07-27" })]);
    const flagged = ranked.map(r => ({ ...r, flags: { periodMismatch: true } }));
    expect(unambiguousReconcileCard(flagged)).toBeNull();
    // The score-margin route is untouched by the flag (it is alone at 120), so
    // bestReconcileCard still surfaces it via THAT route — the flag only ever
    // closes the unambiguous route.
    expect(bestReconcileCardByScore(flagged)?.card.key).toBe("payment:a");

    // A flagged competitor inside 13 days still makes the good card a tie.
    const two = rankFor(d, [
      pay({ id: "a", amount: 571.5, payment_date: "2026-07-27" }),
      pay({ id: "b", amount: 571.5, payment_date: "2026-07-20" }),
    ]).map(r => (r.card.key === "payment:b" ? { ...r, flags: { periodMismatch: true } } : r));
    expect(unambiguousReconcileCard(two)).toBeNull();
  });

  it("requires the amount to match within $0.005", () => {
    const d = dep({ amount: 571.5, transaction_date: "2026-07-27" });
    expect(unambiguousReconcileCard(rankFor(d, [pay({ id: "a", amount: 571.51, payment_date: "2026-07-27" })]))).toBeNull();
    expect(unambiguousReconcileCard(rankFor(d, [pay({ id: "a", amount: 571.504, payment_date: "2026-07-27" })]))?.card.key).toBe("payment:a");
  });

  it("treats a same-amount card with NO date as a blocker (unknown is not far)", () => {
    const d = dep({ transaction_date: "2026-07-27" });
    const ranked = rankFor(d, [
      pay({ id: "a", amount: 571.5, payment_date: "2026-07-27" }),
      pay({ id: "b", amount: 571.5, payment_date: null }),
    ]);
    expect(unambiguousReconcileCard(ranked)).toBeNull();
  });

  it("returns null on an empty pool or a pool with no exact-amount card", () => {
    expect(unambiguousReconcileCard([])).toBeNull();
    expect(unambiguousReconcileCard(undefined)).toBeNull();
    const d = dep();
    expect(unambiguousReconcileCard(rankFor(d, [pay({ id: "a", amount: 100, payment_date: "2026-07-27" })]))).toBeNull();
  });

  it("does not lower the score-margin route: a 40-point gap with no exact amount still yields nothing", () => {
    const ranked = [
      { card: { key: "a" }, score: 120, exactAmount: false, dayGap: 0 },
      { card: { key: "b" }, score: 80, exactAmount: false, dayGap: 0 },
    ];
    expect(bestReconcileCard(ranked)).toBeNull();
  });
});

describe("unambiguousReconcileCard — grouped checks score on the GROUP total", () => {
  // Aug 4 Golden Heritage $2,511.41: check 1425885 on 2026-08-03 (two members,
  // $1,071.34 + $1,440.07) is correct; checks 1422555 (2026-07-01) and 1429349
  // (2026-09-02) are the same two-member composition a month either side.
  const d = dep({ id: "d-2511", amount: 2511.41, transaction_date: "2026-08-04" });
  const group = (gid, ref, date) => [
    pay({ id: `${gid}-a`, amount: 1071.34, payment_date: date, reference_number: ref, check_group_id: gid, resident_id: "r-a" }),
    pay({ id: `${gid}-b`, amount: 1440.07, payment_date: date, reference_number: ref, check_group_id: gid, resident_id: "r-b" }),
  ];
  const payments = [
    ...group("g-jul", "1422555", "2026-07-01"),
    ...group("g-aug", "1425885", "2026-08-03"),
    ...group("g-sep", "1429349", "2026-09-02"),
  ];

  it("qualifies check 1425885 — no member matches $2,511.41 on its own", () => {
    const ranked = rankFor(d, payments);
    const best = unambiguousReconcileCard(ranked);
    expect(best?.card.key).toBe("group:g-aug");
    expect(best.card.ref).toBe("1425885");
    expect(best.card.total).toBe(2511.41);
    expect(best.card.paymentIds).toEqual(["g-aug-a", "g-aug-b"]);
    expect(best.dayGap).toBe(1);
  });

  it("is blocked when a same-total group sits inside the tie zone", () => {
    const ranked = rankFor(d, [...group("g-aug", "1425885", "2026-08-03"), ...group("g-near", "1426000", "2026-08-10")]);
    expect(unambiguousReconcileCard(ranked)).toBeNull();
  });

  it("scores a group off its total, not a member: a lone $1,071.34 card is not an exact match", () => {
    const ranked = rankFor(d, [pay({ id: "lone", amount: 1071.34, payment_date: "2026-08-03" })]);
    expect(ranked[0].exactAmount).toBe(false);
    expect(unambiguousReconcileCard(ranked)).toBeNull();
  });
});

// ── Planning ────────────────────────────────────────────────────────────────

describe("unambiguousReconcileCard — legacy multi-resident checks grouped by check number", () => {
  const AP = "LLC-0002"; // Abundant Peace
  // The observed live case: deposit $2,901.53 on 2026-05-13. Two candidate rows
  // — Richard Peltier $1,481.46 and Linda Golsong $1,420.07 — same date, same
  // ref 1416149, both check_group_id NULL (legacy import). Neither matches the
  // deposit alone; together they match it exactly.
  const LIVE_2901 = {
    deposit: dep({ id: "d-2901", amount: 2901.53, transaction_date: "2026-05-13", llc_id: AP }),
    peltier: pay({ id: "p-peltier", amount: 1481.46, payment_date: "2026-05-13", reference_number: "1416149", llc_id: AP, resident_id: "r-peltier", method: "check" }),
    golsong: pay({ id: "p-golsong", amount: 1420.07, payment_date: "2026-05-13", reference_number: "1416149", llc_id: AP, resident_id: "r-golsong", method: "check" }),
  };

  it("the live case: two LLC-0002 rows sharing ref 1416149 on 2026-05-13 form one card at $2,901.53 and qualify as the unambiguous match", () => {
    const ranked = rankFor(LIVE_2901.deposit, [LIVE_2901.peltier, LIVE_2901.golsong]);
    expect(ranked).toHaveLength(1);
    const only = ranked[0];
    expect(only.card).toMatchObject({ type: "group", derived: true, total: 2901.53, ref: "1416149" });
    expect(only.exactAmount).toBe(true);
    expect(only.dayGap).toBe(0);
    expect(unambiguousReconcileCard(ranked)?.card.key).toBe(`derived:${AP}|1416149|2026-05-13`);
    expect(bestReconcileCard(ranked)?.card.key).toBe(`derived:${AP}|1416149|2026-05-13`);
  });

  it("without the derived grouping neither row alone could ever match (regression guard on the premise)", () => {
    // Same rows, but on different dates: no derived group forms, both are
    // singles, and nothing is at the deposit amount.
    const ranked = rankFor(LIVE_2901.deposit, [LIVE_2901.peltier, { ...LIVE_2901.golsong, payment_date: "2026-05-14" }]);
    expect(ranked).toHaveLength(2);
    expect(ranked.every(r => r.card.type === "single")).toBe(true);
    expect(ranked.every(r => !r.exactAmount)).toBe(true);
    expect(unambiguousReconcileCard(ranked)).toBeNull();
  });

  it("planReadyToReconcile includes the live deposit, scoped to its own LLC, with both member ids", () => {
    const items = planReadyToReconcile({
      deposits: [LIVE_2901.deposit],
      payments: [
        LIVE_2901.peltier,
        LIVE_2901.golsong,
        // Same ref + date in ANOTHER LLC: never merged in, never in scope.
        pay({ id: "p-other", amount: 2901.53 - 1481.46 - 1420.07 + 5, payment_date: "2026-05-13", reference_number: "1416149", llc_id: "LLC-0001" }),
      ],
    });
    expect(items).toHaveLength(1);
    expect(items[0].deposit.id).toBe("d-2901");
    expect(items[0].card.derived).toBe(true);
    expect(items[0].card.paymentIds).toEqual(["p-peltier", "p-golsong"]);
    expect(items[0].memberKeys).toEqual(["payment:p-peltier", "payment:p-golsong"]);
    expect(items[0].date).toBe("2026-05-13");
    expect(items[0].dayGap).toBe(0);
  });

  it("a competing same-amount single card 3 days away still makes it a tie — no special rule for derived groups", () => {
    const ranked = rankFor(LIVE_2901.deposit, [
      LIVE_2901.peltier,
      LIVE_2901.golsong,
      pay({ id: "p-tie", amount: 2901.53, payment_date: "2026-05-10", reference_number: "77", llc_id: AP }),
    ]);
    expect(ranked).toHaveLength(2);
    expect(unambiguousReconcileCard(ranked)).toBeNull();
  });

  it("the batch passes the derived group's member payment ids to the same RPC, exactly as a real group", async () => {
    const pool = { payments: [LIVE_2901.peltier, LIVE_2901.golsong], pniTransactions: [] };
    const items = planReadyToReconcile({ deposits: [LIVE_2901.deposit], ...pool });
    const reconcile = vi.fn(async () => ({ ok: true }));
    const result = await runReadyToReconcileBatch({
      items,
      selectedIds: [LIVE_2901.deposit.id],
      loadPool: async () => pool,
      reconcile,
    });
    expect(result.succeeded).toHaveLength(1);
    expect(result.failed).toHaveLength(0);
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(reconcile.mock.calls[0][0].id).toBe("d-2901");
    expect(reconcile.mock.calls[0][1]).toEqual({ paymentIds: ["p-peltier", "p-golsong"], pniIds: [] });
  });

  it("at run time, if one member was linked elsewhere the derived group no longer forms and the deposit is reported, not force-linked", async () => {
    const items = planReadyToReconcile({ deposits: [LIVE_2901.deposit], payments: [LIVE_2901.peltier, LIVE_2901.golsong] });
    expect(items).toHaveLength(1);
    const reconcile = vi.fn(async () => ({ ok: true }));
    const result = await runReadyToReconcileBatch({
      items,
      selectedIds: [LIVE_2901.deposit.id],
      // Fresh pool: Golsong's row got reconciled to another deposit meanwhile.
      loadPool: async () => ({ payments: [LIVE_2901.peltier, { ...LIVE_2901.golsong, bank_transaction_id: "bt-x" }], pniTransactions: [] }),
      reconcile,
    });
    expect(reconcile).not.toHaveBeenCalled();
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0].reason).toBe(BATCH_REASONS.NO_LONGER_UNAMBIGUOUS);
  });
});

describe("scopedReconcileCards / evaluateDepositMatch", () => {
  it("scopes candidates to the deposit's LLC and applies the dialog's row guards", () => {
    const pool = {
      payments: [
        pay({ id: "same-llc", amount: 571.5 }),
        pay({ id: "other-llc", amount: 571.5, llc_id: "LLC-0001" }),
        pay({ id: "deleted", amount: 571.5, is_soft_deleted: true }),
        pay({ id: "cash", amount: 571.5, cash_not_deposited: true }),
        pay({ id: "linked", amount: 571.5, bank_transaction_id: "x" }),
      ],
      pniTransactions: [
        pni({ id: "pni-ok", amount: 571.5 }),
        pni({ id: "pni-null-llc", amount: 571.5, llc_id: null }),
        pni({ id: "pni-purchase", amount: 571.5, txn_type: "purchase" }),
      ],
    };
    const keys = scopedReconcileCards(pool, GH).map(c => c.key).sort();
    expect(keys).toEqual(["payment:same-llc", "pni:pni-ok"]);
    // Two same-day exact cards → not unambiguous.
    expect(evaluateDepositMatch(dep(), pool)).toBeNull();
    // With the PNI row excluded (consumed), the payment stands alone.
    expect(evaluateDepositMatch(dep(), pool, new Set(["pni:pni-ok"]))?.card.key).toBe("payment:same-llc");
  });

  it("never plans a deposit with no LLC", () => {
    const pool = { payments: [pay({ id: "a", amount: 571.5 })], pniTransactions: [] };
    expect(evaluateDepositMatch(dep({ llc_id: null }), pool)).toBeNull();
  });
});

describe("planReadyToReconcile", () => {
  it("keeps only unambiguous deposits, records both sides, and sorts LLC then date", () => {
    const deposits = [
      dep({ id: "d-gh-late", amount: 571.5, transaction_date: "2026-07-27", llc_id: GH }),
      dep({ id: "d-ap", amount: 200, transaction_date: "2026-05-01", llc_id: "LLC-0001" }),
      dep({ id: "d-gh-early", amount: 90, transaction_date: "2026-03-02", llc_id: GH }),
      dep({ id: "d-tie", amount: 300, transaction_date: "2026-06-10", llc_id: GH }),
      dep({ id: "d-none", amount: 999, transaction_date: "2026-06-10", llc_id: GH }),
    ];
    const pool = {
      payments: [
        LIVE_571.sameDay, LIVE_571.early17,
        pay({ id: "ap-200", amount: 200, payment_date: "2026-04-30", llc_id: "LLC-0001", reference_number: "77" }),
        pay({ id: "tie-a", amount: 300, payment_date: "2026-06-10" }),
        pay({ id: "tie-b", amount: 300, payment_date: "2026-06-05" }),
      ],
      pniTransactions: [pni({ id: "pni-90", amount: 90, transaction_date: "2026-03-01" })],
    };
    const items = planReadyToReconcile({ deposits, ...pool });
    expect(items.map(it => it.deposit.id)).toEqual(["d-ap", "d-gh-early", "d-gh-late"]);

    const gh571 = items.find(it => it.deposit.id === "d-gh-late");
    expect(gh571.card.key).toBe("payment:p-125");
    expect(gh571.amount).toBe(571.5);
    expect(gh571.dayGap).toBe(0);
    expect(gh571.date).toBe("2026-07-27");
    expect(gh571.memberKeys).toEqual(["payment:p-125"]);

    const ap = items.find(it => it.deposit.id === "d-ap");
    expect(ap.card.ref).toBe("77");
    expect(ap.dayGap).toBe(1);

    const pniItem = items.find(it => it.deposit.id === "d-gh-early");
    expect(pniItem.card.kind).toBe("pni");
    expect(pniItem.card.pniCount).toBe(1);
  });

  it("returns [] on empty input", () => {
    expect(planReadyToReconcile({})).toEqual([]);
    expect(planReadyToReconcile({ deposits: [dep()] })).toEqual([]);
  });
});

describe("summarizeSelection / compareReadyItems", () => {
  it("counts and sums only the ticked deposits", () => {
    const items = [
      { deposit: { id: "a" }, amount: 10.1 },
      { deposit: { id: "b" }, amount: 20.2 },
      { deposit: { id: "c" }, amount: 30.3 },
    ];
    expect(summarizeSelection(items, new Set(["a", "c"]))).toEqual({ count: 2, total: 40.4 });
    expect(summarizeSelection(items, [])).toEqual({ count: 0, total: 0 });
  });

  it("orders LLC, then date, then amount, then id", () => {
    const items = [
      { deposit: { id: "z", llc_id: "LLC-0003", transaction_date: "2026-01-01", amount: 5 } },
      { deposit: { id: "y", llc_id: "LLC-0001", transaction_date: "2026-02-01", amount: 5 } },
      { deposit: { id: "x", llc_id: "LLC-0001", transaction_date: "2026-01-01", amount: 9 } },
      { deposit: { id: "w", llc_id: "LLC-0001", transaction_date: "2026-01-01", amount: 5 } },
    ];
    expect([...items].sort(compareReadyItems).map(i => i.deposit.id)).toEqual(["w", "x", "y", "z"]);
  });
});

// ── Batch execution ─────────────────────────────────────────────────────────

describe("runReadyToReconcileBatch", () => {
  const twoDeposits = () => {
    const d1 = dep({ id: "d1", amount: 571.5, transaction_date: "2026-07-27" });
    const d2 = dep({ id: "d2", amount: 200, transaction_date: "2026-05-01" });
    const pool = {
      payments: [
        pay({ id: "p1", amount: 571.5, payment_date: "2026-07-27" }),
        pay({ id: "p2", amount: 200, payment_date: "2026-04-30" }),
      ],
      pniTransactions: [],
    };
    return { d1, d2, pool, items: planReadyToReconcile({ deposits: [d1, d2], ...pool }) };
  };

  it("calls the RPC once per selected deposit with that card's ids, in order, and reports progress", async () => {
    const { pool, items } = twoDeposits();
    const calls = [];
    const progress = [];
    const res = await runReadyToReconcileBatch({
      items,
      selectedIds: new Set(["d1", "d2"]),
      loadPool: async () => pool,
      reconcile: async (deposit, ids) => { calls.push([deposit.id, ids]); return { ok: true, rows_linked: 1, total: deposit.amount }; },
      onProgress: (p) => progress.push({ done: p.done, total: p.total, current: p.current?.deposit.id ?? null }),
    });
    expect(res.total).toBe(2);
    expect(res.succeeded.map(s => s.item.deposit.id)).toEqual(["d2", "d1"]); // LLC/date order: May before July
    expect(res.failed).toEqual([]);
    expect(calls).toEqual([
      ["d2", { paymentIds: ["p2"], pniIds: [] }],
      ["d1", { paymentIds: ["p1"], pniIds: [] }],
    ]);
    expect(progress).toEqual([
      { done: 0, total: 2, current: "d2" },
      { done: 1, total: 2, current: "d1" },
      { done: 2, total: 2, current: null },
    ]);
  });

  it("skips unticked deposits entirely", async () => {
    const { pool, items } = twoDeposits();
    const reconcile = vi.fn(async () => ({ ok: true }));
    const res = await runReadyToReconcileBatch({ items, selectedIds: ["d1"], loadPool: async () => pool, reconcile });
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(reconcile.mock.calls[0][0].id).toBe("d1");
    expect(res.total).toBe(1);
  });

  it("does nothing (no pool read, no RPC) when nothing is selected", async () => {
    const { items } = twoDeposits();
    const loadPool = vi.fn();
    const reconcile = vi.fn();
    const res = await runReadyToReconcileBatch({ items, selectedIds: [], loadPool, reconcile });
    expect(res).toEqual({ succeeded: [], failed: [], total: 0 });
    expect(loadPool).not.toHaveBeenCalled();
    expect(reconcile).not.toHaveBeenCalled();
  });

  it("does NOT abort on a mid-run failure: collects the RPC rejection and continues", async () => {
    const { pool, items } = twoDeposits();
    const reconcile = vi.fn(async (deposit) =>
      deposit.id === "d2"
        ? { ok: false, error: "deposit already resolved (matched/coded/reconciled)" }
        : { ok: true });
    const res = await runReadyToReconcileBatch({ items, selectedIds: ["d1", "d2"], loadPool: async () => pool, reconcile });
    expect(reconcile).toHaveBeenCalledTimes(2);
    expect(res.failed).toHaveLength(1);
    expect(res.failed[0].item.deposit.id).toBe("d2");
    expect(res.failed[0].reason).toBe("deposit already resolved (matched/coded/reconciled)");
    expect(res.failed[0].transport).toBe(false);
    expect(res.succeeded.map(s => s.item.deposit.id)).toEqual(["d1"]);
  });

  it("does NOT abort on a transport error either, and labels it as such", async () => {
    const { pool, items } = twoDeposits();
    const reconcile = vi.fn(async (deposit) => {
      if (deposit.id === "d2") throw new Error("Failed to fetch");
      return { ok: true };
    });
    const res = await runReadyToReconcileBatch({ items, selectedIds: ["d1", "d2"], loadPool: async () => pool, reconcile });
    expect(res.failed).toEqual([expect.objectContaining({ reason: "Failed to fetch", transport: true })]);
    expect(res.succeeded).toHaveLength(1);
  });

  it("never offers a card consumed by an earlier deposit in the same run", async () => {
    // Two deposits at the same amount a day apart; ONE posted card between them.
    // Each looks unambiguous on its own. The first takes the card; the second
    // must be dropped and reported — never force-linked.
    const dA = dep({ id: "dA", amount: 571.5, transaction_date: "2026-07-27" });
    const dB = dep({ id: "dB", amount: 571.5, transaction_date: "2026-07-28" });
    const pool = { payments: [pay({ id: "only", amount: 571.5, payment_date: "2026-07-27" })], pniTransactions: [] };
    const items = planReadyToReconcile({ deposits: [dA, dB], ...pool });
    expect(items.map(it => it.deposit.id)).toEqual(["dA", "dB"]); // both planned, same card
    expect(items[0].card.key).toBe(items[1].card.key);

    const reconcile = vi.fn(async () => ({ ok: true }));
    const res = await runReadyToReconcileBatch({ items, selectedIds: ["dA", "dB"], loadPool: async () => pool, reconcile });
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(reconcile.mock.calls[0][0].id).toBe("dA");
    expect(res.succeeded.map(s => s.item.deposit.id)).toEqual(["dA"]);
    expect(res.failed).toEqual([expect.objectContaining({ reason: BATCH_REASONS.CARD_CONSUMED })]);
    expect(res.failed[0].item.deposit.id).toBe("dB");
  });

  it("re-evaluates against the FRESH pool, not the client list: a card linked elsewhere since is gone", async () => {
    const { d1, d2, items } = twoDeposits();
    // Fresh pool: p1 was linked by someone else in the meantime; a different
    // exact card now exists for d2.
    const fresh = {
      payments: [
        pay({ id: "p1", amount: 571.5, payment_date: "2026-07-27", bank_transaction_id: "someone-else" }),
        pay({ id: "p2", amount: 200, payment_date: "2026-04-30" }),
      ],
      pniTransactions: [],
    };
    const reconcile = vi.fn(async () => ({ ok: true }));
    const res = await runReadyToReconcileBatch({ items, selectedIds: [d1.id, d2.id], loadPool: async () => fresh, reconcile });
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(res.succeeded[0].item.deposit.id).toBe("d2");
    expect(res.failed).toEqual([expect.objectContaining({ reason: BATCH_REASONS.NO_LONGER_UNAMBIGUOUS })]);
  });

  it("refuses to link a card the operator did not see when the fresh answer is a different card", async () => {
    const { d1, items } = twoDeposits();
    const fresh = {
      payments: [pay({ id: "p1-new", amount: 571.5, payment_date: "2026-07-27" })], // p1 gone, a new exact card
      pniTransactions: [],
    };
    const reconcile = vi.fn(async () => ({ ok: true }));
    const res = await runReadyToReconcileBatch({ items, selectedIds: [d1.id], loadPool: async () => fresh, reconcile });
    expect(reconcile).not.toHaveBeenCalled();
    expect(res.failed).toEqual([expect.objectContaining({ reason: BATCH_REASONS.MATCH_CHANGED })]);
  });

  it("drops a deposit that is no longer open when loadDeposits reports it resolved", async () => {
    const { d1, d2, pool, items } = twoDeposits();
    const reconcile = vi.fn(async () => ({ ok: true }));
    const res = await runReadyToReconcileBatch({
      items,
      selectedIds: [d1.id, d2.id],
      loadPool: async () => pool,
      loadDeposits: async () => [{ ...d1, status: "reconciled", has_matched_payments: true }, d2],
      reconcile,
    });
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(reconcile.mock.calls[0][0].id).toBe("d2");
    expect(res.failed).toEqual([expect.objectContaining({ reason: BATCH_REASONS.NOT_OPEN })]);
  });

  it("passes a group's payment AND pni ids to the RPC and consumes every member", async () => {
    const d = dep({ id: "dg", amount: 1050, transaction_date: "2026-07-27" });
    const dDup = dep({ id: "dg2", amount: 1050, transaction_date: "2026-07-28" });
    const pool = {
      payments: [
        pay({ id: "g-a", amount: 500, check_group_id: "g1", reference_number: "1234" }),
        pay({ id: "g-b", amount: 500, check_group_id: "g1", reference_number: "1234" }),
      ],
      pniTransactions: [pni({ id: "g-t", amount: 50, check_group_id: "g1" })],
    };
    const items = planReadyToReconcile({ deposits: [d, dDup], ...pool });
    expect(items).toHaveLength(2);
    const calls = [];
    const res = await runReadyToReconcileBatch({
      items, selectedIds: ["dg", "dg2"], loadPool: async () => pool,
      reconcile: async (deposit, ids) => { calls.push([deposit.id, ids]); return { ok: true }; },
    });
    expect(calls).toEqual([["dg", { paymentIds: ["g-a", "g-b"], pniIds: ["g-t"] }]]);
    expect(res.failed[0].item.deposit.id).toBe("dg2");
    expect(res.failed[0].reason).toBe(BATCH_REASONS.CARD_CONSUMED);
  });
});

// ── balancedClusterMatch ────────────────────────────────────────────────────

const AP2 = "LLC-0002"; // Abundant Peace
const MC_DESC = "MASTER?CARE, INC BILL_PAY   010826 MASTER?CARE, IN ABUNDANT PEACE";

// The live 2026-01-12 case: three identical MasterCare transfers at $4,356.46
// (byte-identical descriptions) and three payments all reading "Acct 1364".
const mcDeposits = () => ["d-mc-1", "d-mc-2", "d-mc-3"].map(id =>
  dep({ id, amount: 4356.46, transaction_date: "2026-01-12", llc_id: AP2, description: MC_DESC }));
const mcPayments = () => ["p-mc-1", "p-mc-2", "p-mc-3"].map(id =>
  pay({ id, amount: 4356.46, payment_date: "2026-01-12", llc_id: AP2, reference_number: "Acct 1364", resident_id: "r-mc" }));

// The live 2026-02-25 case: two $4,288.00 Richard Peltier deposits whose
// descriptions carry Bill.com ids that the two payments carry as references.
const bcDeposits = () => [
  dep({ id: "d-bc-a", amount: 4288, transaction_date: "2026-02-25", llc_id: AP2,
    description: "Mastercare       Bill.com          026MVBRZZ1TS8H9       Mastercare Bill.com 026MVBRZZ1TS" }),
  dep({ id: "d-bc-b", amount: 4288, transaction_date: "2026-02-25", llc_id: AP2,
    description: "Mastercare       Bill.com          026LCGLGL1TS8HA       Mastercare Bill.com 026LCGLGL1TS" }),
];
// Deliberately id-ordered the OTHER way round from the deposits, so id-order
// pairing would cross them exactly as the earlier reconcile did.
const bcPayments = () => [
  pay({ id: "p-bc-a", amount: 4288, payment_date: "2026-02-25", llc_id: AP2, reference_number: "026LCGLGL1TS8HA", resident_id: "r-rp" }),
  pay({ id: "p-bc-b", amount: 4288, payment_date: "2026-02-25", llc_id: AP2, reference_number: "026MVBRZZ1TS8H9", resident_id: "r-rp" }),
];

const rpcOk = () => vi.fn(async (deposit) => ({ ok: true, total: Math.abs(deposit.amount) }));

describe("balancedClusterMatch — qualification", () => {
  it("the live case: 3 deposits + 3 payment cards at $4,356.46 on 2026-01-12 in LLC-0002 qualify as ONE arbitrary cluster", () => {
    const clusters = planBalancedClusters({ deposits: mcDeposits(), payments: mcPayments() });
    expect(clusters).toHaveLength(1);
    const c = clusters[0];
    expect(c.kind).toBe("cluster");
    expect(c.pairing).toBe(CLUSTER_PAIRING.ARBITRARY);
    expect(c.count).toBe(3);
    expect(c.total).toBe(13069.38);
    expect(c.deposits.map(d => d.id)).toEqual(["d-mc-1", "d-mc-2", "d-mc-3"]);
    expect(c.cards.map(k => k.key)).toEqual(["payment:p-mc-1", "payment:p-mc-2", "payment:p-mc-3"]);
    // Deterministic by id on both sides; every payment used exactly once.
    expect(c.pairs.map(p => [p.deposit.id, p.card.key])).toEqual([
      ["d-mc-1", "payment:p-mc-1"], ["d-mc-2", "payment:p-mc-2"], ["d-mc-3", "payment:p-mc-3"],
    ]);
    expect(new Set(c.pairs.map(p => p.card.key)).size).toBe(3);
  });

  it("unambiguousMatch still refuses each of those deposits on its own (the two routes are disjoint)", () => {
    for (const d of mcDeposits()) {
      expect(evaluateDepositMatch(d, { payments: mcPayments(), pniTransactions: [] })).toBeNull();
    }
    expect(planReadyToReconcile({ deposits: mcDeposits(), payments: mcPayments(), clusters: false })).toEqual([]);
  });

  it("planReadyToReconcile carries the cluster as one item counted as three deposits", () => {
    const items = planReadyToReconcile({ deposits: mcDeposits(), payments: mcPayments() });
    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe("cluster");
    expect(countReadyDeposits(items)).toBe(3);
    expect(readyItemId(items[0])).toBe(items[0].key);
    expect(summarizeSelection(items, [items[0].key])).toEqual({ count: 3, total: 13069.38 });
    expect(summarizeSelection(items, [])).toEqual({ count: 0, total: 0 });
  });

  it("3 deposits + 2 payments does not qualify", () => {
    expect(planBalancedClusters({ deposits: mcDeposits(), payments: mcPayments().slice(0, 2) })).toEqual([]);
  });

  it("2 deposits + 3 payments does not qualify", () => {
    expect(planBalancedClusters({ deposits: mcDeposits().slice(0, 2), payments: mcPayments() })).toEqual([]);
  });

  it("a single deposit with a single match is NOT a cluster — it goes through unambiguousMatch unchanged", () => {
    const deposits = mcDeposits().slice(0, 1);
    const payments = mcPayments().slice(0, 1);
    expect(planBalancedClusters({ deposits, payments })).toEqual([]);
    const items = planReadyToReconcile({ deposits, payments });
    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe("single");
    expect(items[0].card.key).toBe("payment:p-mc-1");
  });

  it("same amount on DIFFERENT dates is not one cluster", () => {
    const deposits = mcDeposits();
    deposits[2].transaction_date = "2026-01-13";
    const payments = mcPayments();
    payments[2].payment_date = "2026-01-13";
    // Two deposits on the 12th vs two cards on the 12th → that pair balances;
    // the 13th has one deposit and one card → a single, not a cluster.
    const clusters = planBalancedClusters({ deposits, payments });
    expect(clusters).toHaveLength(1);
    expect(clusters[0].count).toBe(2);
    expect(clusters[0].date).toBe("2026-01-12");
    // A card dated a day off never counts toward P even though it is "near".
    expect(clusterCards({ payments, pniTransactions: [] }, AP2, "2026-01-12", 4356.46).map(c => c.key))
      .toEqual(["payment:p-mc-1", "payment:p-mc-2"]);
  });

  it("same amount and date in a different LLC is not one cluster, and never counts toward P", () => {
    const deposits = mcDeposits();
    deposits[2].llc_id = GH;
    const clusters = planBalancedClusters({ deposits, payments: mcPayments() });
    // LLC-0002: D=2 vs P=3 → no. GH: D=1 → no.
    expect(clusters).toEqual([]);
    const payments = mcPayments();
    payments[2].llc_id = GH;
    const again = planBalancedClusters({ deposits, payments });
    // LLC-0002: D=2 vs P=2 → yes. GH: D=1 → still not a cluster.
    expect(again).toHaveLength(1);
    expect(again[0].llcId).toBe(AP2);
    expect(again[0].count).toBe(2);
  });

  it("a card carrying periodMismatch disqualifies the whole cluster", () => {
    const deposits = mcDeposits();
    const pool = { payments: mcPayments(), pniTransactions: [] };
    const cards = clusterCards(pool, AP2, "2026-01-12", 4356.46);
    expect(cards).toHaveLength(3);
    cards[1].flags = { periodMismatch: true };
    // evaluateBalancedCluster rebuilds cards from the pool, so decorate the pool
    // row's card through the same path the dialog would: flag on the member.
    const flaggedPool = { payments: mcPayments().map((p, i) => (i === 1 ? { ...p, flags: { periodMismatch: true } } : p)), pniTransactions: [] };
    expect(evaluateBalancedCluster(deposits, flaggedPool)).toBeNull();
    expect(evaluateBalancedCluster(deposits, pool)).not.toBeNull();
  });

  it("a PNI card counts toward P like any other card, and D === P is required over the combined count", () => {
    const deposits = mcDeposits().slice(0, 2);
    const payments = mcPayments().slice(0, 1);
    const pniRow = pni({ id: "t-mc", amount: 4356.46, transaction_date: "2026-01-12", llc_id: AP2, reference_number: "Acct 1364" });
    const one = planBalancedClusters({ deposits, payments, pniTransactions: [pniRow] });
    expect(one).toHaveLength(1);
    expect(one[0].cards.map(c => c.key)).toEqual(["payment:p-mc-1", "pni:t-mc"]);
    // A second PNI row tips P to 3 against D=2 → no cluster.
    const two = planBalancedClusters({ deposits, payments, pniTransactions: [pniRow, { ...pniRow, id: "t-mc-2" }] });
    expect(two).toEqual([]);
  });

  it("the guards apply to every card: a consumed or soft-deleted row is not a candidate, so the count drops and the cluster fails", () => {
    const payments = mcPayments();
    payments[0].bank_transaction_id = "some-other-deposit";
    expect(planBalancedClusters({ deposits: mcDeposits(), payments })).toEqual([]);
    const soft = mcPayments();
    soft[0].is_soft_deleted = true;
    expect(planBalancedClusters({ deposits: mcDeposits(), payments: soft })).toEqual([]);
  });

  it("a check group is ONE card, judged on its group total", () => {
    // Two deposits of $200; two cards: a single $200 payment and a real check
    // group whose two members sum to $200.
    const deposits = [
      dep({ id: "d-g-1", amount: 200, transaction_date: "2026-05-13", llc_id: AP2, description: "MOBILE DEPOSIT" }),
      dep({ id: "d-g-2", amount: 200, transaction_date: "2026-05-13", llc_id: AP2, description: "MOBILE DEPOSIT" }),
    ];
    const payments = [
      pay({ id: "p-g-single", amount: 200, payment_date: "2026-05-13", llc_id: AP2 }),
      pay({ id: "p-g-m1", amount: 120, payment_date: "2026-05-13", llc_id: AP2, check_group_id: "grp-1" }),
      pay({ id: "p-g-m2", amount: 80, payment_date: "2026-05-13", llc_id: AP2, check_group_id: "grp-1" }),
    ];
    const clusters = planBalancedClusters({ deposits, payments });
    expect(clusters).toHaveLength(1);
    expect(clusters[0].cards.map(c => c.key).sort()).toEqual(["group:grp-1", "payment:p-g-single"]);
    expect(clusters[0].memberKeys.sort()).toEqual(["payment:p-g-m1", "payment:p-g-m2", "payment:p-g-single"]);
  });
});

describe("balancedClusterMatch — pairing by reference, arbitrary only when nothing distinguishes the sides", () => {
  it("reads reference tokens off a bank description: alphanumeric runs of >= 8 characters only", () => {
    expect(REFERENCE_TOKEN_MIN).toBe(8);
    expect([...referenceTokens("Mastercare       Bill.com          026MVBRZZ1TS8H9       Mastercare Bill.com 026MVBRZZ1TS")])
      .toEqual(["MASTERCARE", "026MVBRZZ1TS8H9", "026MVBRZZ1TS"]);
    // A 6-digit date, "Acct", "1364", "BILL", "PAY" are all too short.
    expect([...referenceTokens(MC_DESC)]).toEqual(["ABUNDANT"]);
    expect([...referenceTokens("Acct 1364")]).toEqual([]);
    expect([...referenceTokens("ABC1234")]).toEqual([]);   // 7 chars: not a reference
    expect([...referenceTokens("ABC12345")]).toEqual(["ABC12345"]);
    expect([...referenceTokens(null)]).toEqual([]);
  });

  it("a token shorter than 8 characters never pairs, even when it equals a card reference exactly", () => {
    const deposits = [
      dep({ id: "d-s-1", amount: 100, transaction_date: "2026-06-01", llc_id: AP2, description: "ACH 1234567" }),
      dep({ id: "d-s-2", amount: 100, transaction_date: "2026-06-01", llc_id: AP2, description: "ACH 7654321" }),
    ];
    const payments = [
      pay({ id: "p-s-1", amount: 100, payment_date: "2026-06-01", llc_id: AP2, reference_number: "7654321" }),
      pay({ id: "p-s-2", amount: 100, payment_date: "2026-06-01", llc_id: AP2, reference_number: "1234567" }),
    ];
    // No token → no reference pairing; descriptions differ → not arbitrary either.
    expect(planBalancedClusters({ deposits, payments })).toEqual([]);
  });

  it("reference pairing: distinct Bill.com ids on both sides pair by reference, NOT by id order — the reverse of id order", () => {
    const clusters = planBalancedClusters({ deposits: bcDeposits(), payments: bcPayments() });
    expect(clusters).toHaveLength(1);
    const c = clusters[0];
    expect(c.pairing).toBe(CLUSTER_PAIRING.REFERENCE);
    expect(c.pairs.map(p => [p.deposit.id, p.card.key, p.ref])).toEqual([
      ["d-bc-a", "payment:p-bc-b", "026MVBRZZ1TS8H9"],
      ["d-bc-b", "payment:p-bc-a", "026LCGLGL1TS8HA"],
    ]);
    // Id order would have produced the crossed links the earlier reconcile made.
    const byIdOrder = c.deposits.map((d, i) => [d.id, c.cards[i].key]);
    expect(byIdOrder).toEqual([["d-bc-a", "payment:p-bc-a"], ["d-bc-b", "payment:p-bc-b"]]);
    expect(c.pairs.map(p => [p.deposit.id, p.card.key])).not.toEqual(byIdOrder);
  });

  it("reference matching is case-insensitive and trims the card reference", () => {
    const payments = bcPayments().map(p => ({ ...p, reference_number: `  ${p.reference_number.toLowerCase()} ` }));
    const c = planBalancedClusters({ deposits: bcDeposits(), payments })[0];
    expect(c?.pairing).toBe(CLUSTER_PAIRING.REFERENCE);
    expect(c.pairs.map(p => p.card.key)).toEqual(["payment:p-bc-b", "payment:p-bc-a"]);
  });

  it("partial: 3 deposits where only 2 descriptions carry matching tokens → the cluster does not qualify at all", () => {
    const deposits = [
      ...bcDeposits(),
      dep({ id: "d-bc-c", amount: 4288, transaction_date: "2026-02-25", llc_id: AP2, description: "Mastercare Bill.com" }),
    ];
    const payments = [
      ...bcPayments(),
      pay({ id: "p-bc-c", amount: 4288, payment_date: "2026-02-25", llc_id: AP2, reference_number: "026ZZZZZZ1TS8HZ", resident_id: "r-rp" }),
    ];
    expect(planBalancedClusters({ deposits, payments })).toEqual([]);
    expect(pairClusterSides(deposits, clusterCards({ payments, pniTransactions: [] }, AP2, "2026-02-25", 4288))).toBeNull();
  });

  it("two deposits naming the SAME card reference do not resolve — that is a token hit that did not pair, so the cluster is left to the dialog", () => {
    const deposits = bcDeposits().map(d => ({ ...d, description: "Mastercare Bill.com 026MVBRZZ1TS8H9" }));
    expect(planBalancedClusters({ deposits, payments: bcPayments() })).toEqual([]);
  });

  it("arbitrary: the live 2026-01-12 $4,356.46 case (identical descriptions, every ref 'Acct 1364') qualifies via route 4", () => {
    const c = planBalancedClusters({ deposits: mcDeposits(), payments: mcPayments() })[0];
    expect(c.pairing).toBe(CLUSTER_PAIRING.ARBITRARY);
    expect(c.pairs.every(p => p.ref === null)).toBe(true);
    // All-blank references are as indistinguishable as all-identical ones.
    const blank = planBalancedClusters({ deposits: mcDeposits(), payments: mcPayments().map(p => ({ ...p, reference_number: null })) })[0];
    expect(blank?.pairing).toBe(CLUSTER_PAIRING.ARBITRARY);
  });

  it("TWO residents never qualify as arbitrary, whatever the references look like (live Golden Heritage 2026-07-03 $1,216.20, Lopez / Swindell)", () => {
    const deposits = [
      dep({ id: "d-gh-1", amount: 1216.2, transaction_date: "2026-07-03", llc_id: GH, description: "Mastercare Bill.com 996UZFOMJ133WXK Mastercare Bill.com 996UZFOMJ133WXK Inv E" }),
      dep({ id: "d-gh-2", amount: 1216.2, transaction_date: "2026-07-03", llc_id: GH, description: "Mastercare Bill.com 996MTQKZX133WXJ Mastercare Bill.com 996MTQKZX133WXJ Inv V" }),
    ];
    const payments = [
      pay({ id: "p-gh-1", amount: 1216.2, payment_date: "2026-07-03", llc_id: GH, reference_number: "ach", resident_id: "r-lopez" }),
      pay({ id: "p-gh-2", amount: 1216.2, payment_date: "2026-07-03", llc_id: GH, reference_number: "ach", resident_id: "r-swindell" }),
    ];
    // Two different residents: an arbitrary pairing here could be a real error.
    expect(planBalancedClusters({ deposits, payments })).toEqual([]);
    // Even with identical descriptions and identical blank refs it is still
    // two residents — but that IS the original route 4, which never looked at
    // residents. Pin that the original route is unchanged: identical on both
    // sides qualifies regardless of resident.
    const identical = deposits.map(d => ({ ...d, description: "SAME" }));
    const blank = payments.map(p => ({ ...p, reference_number: null }));
    expect(planBalancedClusters({ deposits: identical, payments: blank })[0]?.pairing).toBe(CLUSTER_PAIRING.ARBITRARY);
  });

  it("not arbitrary when the card references differ and nothing on the bank side names them", () => {
    const payments = mcPayments();
    payments[0].reference_number = "Acct 9999";
    expect(planBalancedClusters({ deposits: mcDeposits(), payments })).toEqual([]);
  });
});

describe("balancedClusterMatch — route 4b: one resident, no usable reference", () => {
  const AB = "LLC-0001"; // Abounding Peace
  const bc = (id) => `Mastercare Bill.com ${id} Mastercare Bill.com ${id} Inv X`;
  // A live single-resident cluster: n deposits with distinct Bill.com ids, n
  // payments for one resident whose references are blank or a method literal.
  const live = ({ llc, date, amount, ids, ref, resident }) => ({
    deposits: ids.map((bid, i) => dep({ id: `d-${resident}-${i}`, amount, transaction_date: date, llc_id: llc, description: bc(bid) })),
    payments: ids.map((_, i) => pay({ id: `p-${resident}-${i}`, amount, payment_date: date, llc_id: llc, reference_number: ref, resident_id: `r-${resident}` })),
  });
  const LIVE_SIX = [
    live({ llc: AB, date: "2026-03-10", amount: 8500, ids: ["11210304061", "11210304222", "11210179230"], ref: null, resident: "pecor" }),
    live({ llc: AB, date: "2026-04-08", amount: 5085.8, ids: ["015EHHHOAKXUH77", "015IQVOPRAXUH76"], ref: null, resident: "havens" }),
    live({ llc: GH, date: "2026-07-03", amount: 4550, ids: ["996DLUOYG133WY2", "996WSTKCC133WY1"], ref: "ACH", resident: "eggen" }),
    live({ llc: GH, date: "2026-07-03", amount: 8592.8, ids: ["996VNRFME133WYR", "996NXXEXD133WYQ"], ref: "ACH", resident: "pathak" }),
    live({ llc: GH, date: "2026-07-06", amount: 5128.5, ids: ["996HIZFJI13A4D7", "996COUQNT13A4D6", "996AGNBRF13A4D5"], ref: "ACH", resident: "yates" }),
    live({ llc: GH, date: "2026-07-06", amount: 7500, ids: ["996AAXRAW13A4DD", "996GUODRV13A4DB"], ref: "ach", resident: "neptune" }),
  ];

  it("each of the six live single-resident clusters qualifies via the same-resident branch, paired by id", () => {
    for (const c of LIVE_SIX) {
      const clusters = planBalancedClusters(c);
      expect(clusters).toHaveLength(1);
      expect(clusters[0].pairing).toBe(CLUSTER_PAIRING.SAME_RESIDENT);
      expect(clusters[0].count).toBe(c.deposits.length);
      expect(clusters[0].pairs.map(p => [p.deposit.id, p.card.key]))
        .toEqual(c.deposits.map((d, i) => [d.id, `payment:${c.payments[i].id}`]));
      expect(clusters[0].pairs.every(p => p.ref === null)).toBe(true);
    }
    // All six together, in one pool, are six clusters and fourteen deposits.
    const all = planBalancedClusters({
      deposits: LIVE_SIX.flatMap(c => c.deposits),
      payments: LIVE_SIX.flatMap(c => c.payments),
    });
    expect(all).toHaveLength(6);
    expect(countReadyDeposits(all)).toBe(14);
  });

  it("the descriptions differing is exactly the point — the original route 4 would refuse these", () => {
    const c = LIVE_SIX[2];
    expect(new Set(c.deposits.map(d => d.description)).size).toBe(2);
    expect(pairClusterSides(c.deposits, clusterCards({ payments: c.payments, pniTransactions: [] }, GH, "2026-07-03", 4550))?.pairing)
      .toBe(CLUSTER_PAIRING.SAME_RESIDENT);
  });

  it("a single-resident cluster where one card carries a REAL reference does not qualify via this branch", () => {
    const c = live({ llc: GH, date: "2026-07-03", amount: 4550, ids: ["996DLUOYG133WY2", "996WSTKCC133WY1"], ref: "ACH", resident: "eggen" });
    // A Bill.com id on one payment that names neither deposit: it is a usable
    // reference, so reference pairing is the only route — and it fails.
    c.payments[0].reference_number = "015ROZQKIOXUH70";
    expect(planBalancedClusters(c)).toEqual([]);
    // When that reference DOES name a deposit, it is partial (1 of 2) → still excluded.
    c.payments[0].reference_number = "996DLUOYG133WY2";
    expect(planBalancedClusters(c)).toEqual([]);
    // Both referenced → reference pairing, not this branch.
    c.payments[1].reference_number = "996WSTKCC133WY1";
    expect(planBalancedClusters(c)[0]?.pairing).toBe(CLUSTER_PAIRING.REFERENCE);
  });

  it("a card with a null resident_id disqualifies the cluster", () => {
    const c = live({ llc: GH, date: "2026-07-06", amount: 7500, ids: ["996AAXRAW13A4DD", "996GUODRV13A4DB"], ref: "ACH", resident: "neptune" });
    c.payments[1].resident_id = null;
    expect(planBalancedClusters(c)).toEqual([]);
    c.payments[1].resident_id = "";
    expect(planBalancedClusters(c)).toEqual([]);
  });

  it("a check group spanning two residents is two residents, not one card's worth of one", () => {
    const deposits = [
      dep({ id: "d-g-1", amount: 200, transaction_date: "2026-05-13", llc_id: GH, description: bc("996AAAAAAAAAAA1") }),
      dep({ id: "d-g-2", amount: 200, transaction_date: "2026-05-13", llc_id: GH, description: bc("996BBBBBBBBBBB2") }),
    ];
    const payments = [
      pay({ id: "p-g-single", amount: 200, payment_date: "2026-05-13", llc_id: GH, reference_number: "ACH", resident_id: "r-one" }),
      pay({ id: "p-g-m1", amount: 120, payment_date: "2026-05-13", llc_id: GH, check_group_id: "grp-1", reference_number: "ACH", resident_id: "r-one" }),
      pay({ id: "p-g-m2", amount: 80, payment_date: "2026-05-13", llc_id: GH, check_group_id: "grp-1", reference_number: "ACH", resident_id: "r-two" }),
    ];
    expect(planBalancedClusters({ deposits, payments })).toEqual([]);
    payments[2].resident_id = "r-one";
    expect(planBalancedClusters({ deposits, payments })[0]?.pairing).toBe(CLUSTER_PAIRING.SAME_RESIDENT);
  });

  it("the non-distinguishing list is explicit: EFT / CHECK / WIRE / ACH in any case are not references; a Bill.com id or any other string is", () => {
    expect(NON_DISTINGUISHING_REFERENCES).toEqual(["ACH", "CHECK", "WIRE", "EFT"]);
    for (const r of ["EFT", "eft", " Eft ", "ACH", "ach", "CHECK", "WIRE", "", "   ", null, undefined]) {
      expect(isUsableReference(r)).toBe(false);
    }
    for (const r of ["015ROZQKIOXUH70", "Acct 1364", "ACH1", "X", "1234", "ACH transfer"]) {
      expect(isUsableReference(r)).toBe(true);
    }
    const eft = live({ llc: GH, date: "2026-07-06", amount: 7500, ids: ["996AAXRAW13A4DD", "996GUODRV13A4DB"], ref: "EFT", resident: "neptune" });
    expect(planBalancedClusters(eft)[0]?.pairing).toBe(CLUSTER_PAIRING.SAME_RESIDENT);
    const real = live({ llc: GH, date: "2026-07-06", amount: 7500, ids: ["996AAXRAW13A4DD", "996GUODRV13A4DB"], ref: "015ROZQKIOXUH70", resident: "neptune" });
    expect(planBalancedClusters(real)).toEqual([]);
  });

  it("the runner executes a same-resident cluster like any other, and re-derives it with the same pairing at run time", async () => {
    const c = LIVE_SIX[4]; // Yates, 3 × $5,128.50
    const items = planReadyToReconcile(c);
    expect(items).toHaveLength(1);
    const reconcile = rpcOk();
    const res = await runReadyToReconcileBatch({
      items, selectedIds: [items[0].key],
      loadPool: async () => ({ payments: c.payments, pniTransactions: [] }),
      loadDeposits: async () => c.deposits,
      reconcile,
    });
    expect(reconcile).toHaveBeenCalledTimes(3);
    expect(res.succeeded).toHaveLength(3);
    expect(new Set(reconcile.mock.calls.map(([, ids]) => ids.paymentIds[0])).size).toBe(3);
  });
});

describe("balancedClusterMatch — execution", () => {
  it("the live case: three RPC calls, one per deposit, each with a distinct payment id, every payment consumed exactly once", async () => {
    const items = planReadyToReconcile({ deposits: mcDeposits(), payments: mcPayments() });
    const reconcile = rpcOk();
    const progress = [];
    const res = await runReadyToReconcileBatch({
      items,
      selectedIds: [items[0].key],
      loadPool: async () => ({ payments: mcPayments(), pniTransactions: [] }),
      loadDeposits: async () => mcDeposits(),
      reconcile,
      onProgress: (p) => progress.push(p.done),
    });
    expect(res.total).toBe(3);
    expect(res.succeeded).toHaveLength(3);
    expect(res.failed).toEqual([]);
    expect(reconcile).toHaveBeenCalledTimes(3);
    const calls = reconcile.mock.calls.map(([d, ids]) => [d.id, ids.paymentIds, ids.pniIds]);
    expect(calls).toEqual([
      ["d-mc-1", ["p-mc-1"], []], ["d-mc-2", ["p-mc-2"], []], ["d-mc-3", ["p-mc-3"], []],
    ]);
    expect(new Set(calls.map(c => c[1][0])).size).toBe(3);
    expect(progress).toEqual([0, 1, 2, 3]);
  });

  it("reference-paired clusters are executed by reference, not id order", async () => {
    const items = planReadyToReconcile({ deposits: bcDeposits(), payments: bcPayments() });
    const reconcile = rpcOk();
    await runReadyToReconcileBatch({
      items, selectedIds: [items[0].key],
      loadPool: async () => ({ payments: bcPayments(), pniTransactions: [] }),
      loadDeposits: async () => bcDeposits(),
      reconcile,
    });
    expect(reconcile.mock.calls.map(([d, ids]) => [d.id, ids.paymentIds[0]]))
      .toEqual([["d-bc-a", "p-bc-b"], ["d-bc-b", "p-bc-a"]]);
  });

  it("at run time, one payment consumed since planning → the whole cluster is skipped and reported, zero RPC calls", async () => {
    const items = planReadyToReconcile({ deposits: mcDeposits(), payments: mcPayments() });
    const reconcile = rpcOk();
    const freshPayments = mcPayments();
    freshPayments[1].bank_transaction_id = "linked-elsewhere-meanwhile";
    const res = await runReadyToReconcileBatch({
      items, selectedIds: [items[0].key],
      loadPool: async () => ({ payments: freshPayments, pniTransactions: [] }),
      loadDeposits: async () => mcDeposits(),
      reconcile,
    });
    expect(reconcile).not.toHaveBeenCalled();
    expect(res.succeeded).toEqual([]);
    expect(res.failed).toHaveLength(3);
    expect(res.failed.map(f => f.item.deposit.id)).toEqual(["d-mc-1", "d-mc-2", "d-mc-3"]);
    expect(res.failed.every(f => f.reason === BATCH_REASONS.CLUSTER_NOT_BALANCED)).toBe(true);
    expect(res.total).toBe(3);
  });

  it("at run time, one deposit resolved since planning → the whole cluster is skipped, zero RPC calls", async () => {
    const items = planReadyToReconcile({ deposits: mcDeposits(), payments: mcPayments() });
    const reconcile = rpcOk();
    const fresh = mcDeposits();
    fresh[2].has_matched_payments = true;
    const res = await runReadyToReconcileBatch({
      items, selectedIds: [items[0].key],
      loadPool: async () => ({ payments: mcPayments(), pniTransactions: [] }),
      loadDeposits: async () => fresh,
      reconcile,
    });
    expect(reconcile).not.toHaveBeenCalled();
    expect(res.failed).toHaveLength(3);
    expect(res.failed.every(f => f.reason === BATCH_REASONS.CLUSTER_NOT_BALANCED)).toBe(true);
  });

  it("a cluster consumed by an EARLIER item in the same run is skipped whole, and a card the operator never saw is never linked", async () => {
    // A single that consumes p-mc-1 first (its own deposit on the 12th at the
    // same amount would make it a cluster, so give it a different amount pool):
    // simulate by planning the cluster, then letting the fresh pool swap one
    // card for a new one the operator never saw.
    const items = planReadyToReconcile({ deposits: mcDeposits(), payments: mcPayments() });
    const reconcile = rpcOk();
    const swapped = mcPayments();
    swapped[2] = pay({ id: "p-mc-NEW", amount: 4356.46, payment_date: "2026-01-12", llc_id: AP2, reference_number: "Acct 1364", resident_id: "r-mc" });
    const res = await runReadyToReconcileBatch({
      items, selectedIds: [items[0].key],
      loadPool: async () => ({ payments: swapped, pniTransactions: [] }),
      loadDeposits: async () => mcDeposits(),
      reconcile,
    });
    expect(reconcile).not.toHaveBeenCalled();
    expect(res.failed.every(f => f.reason === BATCH_REASONS.CLUSTER_CHANGED)).toBe(true);
  });

  it("an RPC rejection inside a cluster does not abort the remaining pairs or the rest of the run", async () => {
    const single = dep({ id: "d-one", amount: 50, transaction_date: "2026-01-20", llc_id: AP2 });
    const singlePay = pay({ id: "p-one", amount: 50, payment_date: "2026-01-20", llc_id: AP2 });
    const allDeposits = [...mcDeposits(), single];
    const allPayments = [...mcPayments(), singlePay];
    const items = planReadyToReconcile({ deposits: allDeposits, payments: allPayments });
    expect(items.map(it => it.kind)).toEqual(["cluster", "single"]);
    const reconcile = vi.fn(async (deposit) =>
      deposit.id === "d-mc-2" ? { ok: false, error: "Deposit is locked" } : { ok: true, total: Math.abs(deposit.amount) });
    const res = await runReadyToReconcileBatch({
      items, selectedIds: items.map(readyItemId),
      loadPool: async () => ({ payments: allPayments, pniTransactions: [] }),
      loadDeposits: async () => allDeposits,
      reconcile,
    });
    expect(reconcile).toHaveBeenCalledTimes(4);
    expect(res.total).toBe(4);
    expect(res.succeeded.map(r => r.item.deposit.id)).toEqual(["d-mc-1", "d-mc-3", "d-one"]);
    expect(res.failed.map(f => [f.item.deposit.id, f.reason])).toEqual([["d-mc-2", "Deposit is locked"]]);
  });

  it("an unticked cluster is skipped entirely, and ticking is all-or-nothing (there is no per-deposit id to tick)", async () => {
    const items = planReadyToReconcile({ deposits: mcDeposits(), payments: mcPayments() });
    const reconcile = rpcOk();
    const res = await runReadyToReconcileBatch({
      items, selectedIds: ["d-mc-1", "d-mc-2"], // deposit ids are not a cluster's tick
      loadPool: async () => ({ payments: mcPayments(), pniTransactions: [] }),
      reconcile,
    });
    expect(reconcile).not.toHaveBeenCalled();
    expect(res.total).toBe(0);
  });
});
