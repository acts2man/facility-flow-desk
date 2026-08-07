import { describe, it, expect } from "vitest";
import {
  normalizeCandidate,
  groupReconcileCandidates,
  buildReconcileCards,
  sumSelectedCards,
  sumSelectedByKind,
  collectSelectedIds,
  isExactSum,
  isLivePniDeposit,
  pniMatchesLlcScope,
} from "@/lib/reconcileGrouping";

describe("normalizeCandidate", () => {
  it("normalizes a payment row (abs amount, reference_number)", () => {
    const c = normalizeCandidate(
      { id: "p1", amount: 500, check_group_id: "g1", reference_number: "1234" },
      "payment"
    );
    expect(c).toMatchObject({ kind: "payment", id: "p1", amount: 500, checkGroupId: "g1", ref: "1234" });
  });

  it("normalizes a PNI row (falls back source_name for ref, no group → null)", () => {
    const c = normalizeCandidate(
      { id: "t1", amount: -50, source_name: "CEPS" },
      "pni"
    );
    expect(c).toMatchObject({ kind: "pni", id: "t1", amount: 50, checkGroupId: null, ref: "CEPS" });
  });

  it("prefers reference_number over source_name for a PNI row", () => {
    const c = normalizeCandidate({ id: "t2", amount: 25, reference_number: "9999", source_name: "CEPS" }, "pni");
    expect(c.ref).toBe("9999");
  });
});

describe("groupReconcileCandidates", () => {
  it("collapses rows sharing a check_group_id into one group card summing all members", () => {
    // The $1,050 mixed check: two $500 invoice payments + one $50 PNI, one group.
    const cards = groupReconcileCandidates([
      normalizeCandidate({ id: "p1", amount: 500, check_group_id: "g1", reference_number: "1234" }, "payment"),
      normalizeCandidate({ id: "p2", amount: 500, check_group_id: "g1", reference_number: "1234" }, "payment"),
      normalizeCandidate({ id: "t1", amount: 50, check_group_id: "g1" }, "pni"),
    ]);
    expect(cards).toHaveLength(1);
    const g = cards[0];
    expect(g.type).toBe("group");
    expect(g.total).toBe(1050);
    expect(g.paymentCount).toBe(2);
    expect(g.pniCount).toBe(1);
    expect(g.paymentIds).toEqual(["p1", "p2"]);
    expect(g.pniIds).toEqual(["t1"]);
    expect(g.ref).toBe("1234");
    expect(g.key).toBe("group:g1");
  });

  it("renders ungrouped rows (null check_group_id) individually", () => {
    const cards = groupReconcileCandidates([
      normalizeCandidate({ id: "p1", amount: 200 }, "payment"),
      normalizeCandidate({ id: "t1", amount: 75 }, "pni"),
    ]);
    expect(cards).toHaveLength(2);
    expect(cards[0]).toMatchObject({ type: "single", kind: "payment", total: 200, key: "payment:p1" });
    expect(cards[0].paymentIds).toEqual(["p1"]);
    expect(cards[1]).toMatchObject({ type: "single", kind: "pni", total: 75, key: "pni:t1" });
    expect(cards[1].pniIds).toEqual(["t1"]);
  });

  it("keeps two distinct groups separate and preserves first-appearance order", () => {
    const cards = groupReconcileCandidates([
      normalizeCandidate({ id: "p1", amount: 100, check_group_id: "gB" }, "payment"),
      normalizeCandidate({ id: "p2", amount: 300, check_group_id: "gA" }, "payment"),
      normalizeCandidate({ id: "p3", amount: 100, check_group_id: "gB" }, "payment"),
    ]);
    expect(cards.map((c) => c.groupId)).toEqual(["gB", "gA"]);
    expect(cards[0].total).toBe(200); // gB: 100 + 100
    expect(cards[1].total).toBe(300); // gA
  });

  it("a group with a single member still collapses to one group card", () => {
    const cards = groupReconcileCandidates([
      normalizeCandidate({ id: "p1", amount: 500, check_group_id: "g1" }, "payment"),
    ]);
    expect(cards).toHaveLength(1);
    expect(cards[0].type).toBe("group");
    expect(cards[0].total).toBe(500);
  });
});

describe("buildReconcileCards", () => {
  it("merges payment + PNI lists then groups them", () => {
    const cards = buildReconcileCards({
      payments: [
        { id: "p1", amount: 500, check_group_id: "g1" },
        { id: "p9", amount: 999 }, // ungrouped
      ],
      pniTransactions: [{ id: "t1", amount: 50, check_group_id: "g1" }],
    });
    expect(cards).toHaveLength(2);
    const group = cards.find((c) => c.type === "group");
    expect(group.total).toBe(550);
    expect(group.paymentIds).toEqual(["p1"]);
    expect(group.pniIds).toEqual(["t1"]);
    const single = cards.find((c) => c.type === "single");
    expect(single.total).toBe(999);
  });

  it("empty inputs produce no cards", () => {
    expect(buildReconcileCards({})).toEqual([]);
    expect(buildReconcileCards({ payments: [], pniTransactions: [] })).toEqual([]);
  });
});

describe("sumSelectedCards + collectSelectedIds", () => {
  const cards = buildReconcileCards({
    payments: [
      { id: "p1", amount: 500, check_group_id: "g1" },
      { id: "p2", amount: 500, check_group_id: "g1" },
      { id: "p9", amount: 200 },
    ],
    pniTransactions: [{ id: "t1", amount: 50, check_group_id: "g1" }],
  });

  it("summing the group card counts every member (payments + PNI)", () => {
    const sum = sumSelectedCards(cards, new Set(["group:g1"]));
    expect(sum).toBe(1050);
  });

  it("summing across a group card and a single card", () => {
    const sum = sumSelectedCards(cards, new Set(["group:g1", "payment:p9"]));
    expect(sum).toBe(1250);
  });

  it("unknown / unselected keys contribute nothing", () => {
    expect(sumSelectedCards(cards, new Set())).toBe(0);
    expect(sumSelectedCards(cards, ["nope"])).toBe(0);
  });

  it("collectSelectedIds splits a selected group into the two RPC arrays", () => {
    const { paymentIds, pniIds } = collectSelectedIds(cards, new Set(["group:g1"]));
    expect(paymentIds).toEqual(["p1", "p2"]);
    expect(pniIds).toEqual(["t1"]);
  });

  it("collectSelectedIds gathers ids across a group + single selection", () => {
    const { paymentIds, pniIds } = collectSelectedIds(cards, new Set(["group:g1", "payment:p9"]));
    expect(paymentIds).toEqual(["p1", "p2", "p9"]);
    expect(pniIds).toEqual(["t1"]);
  });

  it("a PNI-only selection yields an empty payment array", () => {
    const pniCards = buildReconcileCards({ pniTransactions: [{ id: "t5", amount: 40 }] });
    const { paymentIds, pniIds } = collectSelectedIds(pniCards, new Set(["pni:t5"]));
    expect(paymentIds).toEqual([]);
    expect(pniIds).toEqual(["t5"]);
  });
});

describe("isExactSum", () => {
  it("true within a penny, false outside", () => {
    expect(isExactSum(1050, 1050)).toBe(true);
    expect(isExactSum(1050, 1049.995)).toBe(true);
    expect(isExactSum(1050, 1049)).toBe(false);
  });
  it("PNI amounts are what close the gap on a mixed check", () => {
    // Payments alone ($1,000) never match; adding the $50 PNI does.
    expect(isExactSum(1050, 1000)).toBe(false);
    expect(isExactSum(1050, 1050)).toBe(true);
  });
});

describe("sumSelectedByKind", () => {
  const cards = buildReconcileCards({
    payments: [
      { id: "p1", amount: 1000, check_group_id: "g1", reference_number: "1234" },
      { id: "p2", amount: 402.61 },
    ],
    pniTransactions: [
      { id: "t1", amount: 41.46, check_group_id: "g1" },
      { id: "t2", amount: 60 },
    ],
  });

  it("splits a MIXED group card into its invoice and PNI halves", () => {
    // group:g1 = $1,000 payment + $41.46 PNI.
    const s = sumSelectedByKind(cards, new Set(["group:g1"]));
    expect(s).toEqual({ payments: 1000, pni: 41.46, total: 1041.46, paymentRows: 1, pniRows: 1 });
  });

  it("adds a lone payment card to the invoice half only", () => {
    const s = sumSelectedByKind(cards, new Set(["group:g1", "payment:p2"]));
    expect(s.payments).toBe(1402.61);
    expect(s.pni).toBe(41.46);
    expect(s.total).toBe(1444.07);
    expect(s.paymentRows).toBe(2);
    expect(s.pniRows).toBe(1);
  });

  it("reports a PNI-ONLY selection with zero invoice money", () => {
    const s = sumSelectedByKind(cards, new Set(["pni:t2"]));
    expect(s).toEqual({ payments: 0, pni: 60, total: 60, paymentRows: 0, pniRows: 1 });
  });

  it("counts nothing for an empty or unknown selection", () => {
    expect(sumSelectedByKind(cards, new Set())).toEqual(
      { payments: 0, pni: 0, total: 0, paymentRows: 0, pniRows: 0 }
    );
    expect(sumSelectedByKind(cards, new Set(["pni:nope"])).total).toBe(0);
  });

  it("agrees with sumSelectedCards on the total", () => {
    const keys = new Set(["group:g1", "payment:p2", "pni:t2"]);
    expect(sumSelectedByKind(cards, keys).total).toBe(sumSelectedCards(cards, keys));
  });
});

describe("isLivePniDeposit", () => {
  const live = { id: "t1", txn_type: "deposit", amount: 50 };

  it("accepts an unlinked, live PNI deposit", () => {
    expect(isLivePniDeposit(live)).toBe(true);
  });

  // Each of these is a row the RPC rejects server-side; the picker must not
  // offer any of them.
  it.each([
    ["already linked to a deposit", { bank_transaction_id: "bt1" }],
    ["written off", { written_off_at: "2026-01-01T00:00:00Z" }],
    ["voided", { voided_at: "2026-01-01T00:00:00Z" }],
    ["soft-deleted", { deleted_at: "2026-01-01T00:00:00Z" }],
    ["a purchase, not a deposit", { txn_type: "purchase" }],
  ])("rejects a row that is %s", (_label, patch) => {
    expect(isLivePniDeposit({ ...live, ...patch })).toBe(false);
  });

  it("rejects a missing row", () => {
    expect(isLivePniDeposit(null)).toBe(false);
    expect(isLivePniDeposit(undefined)).toBe(false);
  });
});

describe("pniMatchesLlcScope", () => {
  it("keeps a row whose LLC matches the deposit's", () => {
    expect(pniMatchesLlcScope({ llc_id: "LLC-0003" }, "LLC-0003")).toBe(true);
  });

  it("drops a row belonging to a DIFFERENT LLC", () => {
    expect(pniMatchesLlcScope({ llc_id: "LLC-0007" }, "LLC-0003")).toBe(false);
  });

  it("keeps an unattributed (null llc_id) row — absent, not foreign", () => {
    expect(pniMatchesLlcScope({ llc_id: null }, "LLC-0003")).toBe(true);
    expect(pniMatchesLlcScope({}, "LLC-0003")).toBe(true);
  });

  it("keeps everything when the scope is cleared (All LLCs)", () => {
    expect(pniMatchesLlcScope({ llc_id: "LLC-0007" }, undefined)).toBe(true);
    expect(pniMatchesLlcScope({ llc_id: "LLC-0007" }, null)).toBe(true);
  });
});
