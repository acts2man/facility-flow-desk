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
