import { describe, it, expect } from "vitest";
import {
  normalizeCandidate,
  derivedGroupKey,
  looksLikeCheckNumber,
  groupReconcileCandidates,
  buildReconcileCards,
  sumSelectedCards,
  sumSelectedByKind,
  collectSelectedIds,
  isExactSum,
  isLivePniDeposit,
  pniMatchesLlcScope,
  scoreReconcileRow,
  scoreReconcileCard,
  reconcileCardDate,
  rankReconcileCards,
  bestReconcileCard,
  isNearDepositDate,
  isAtMostDeposit,
  RECONCILE_WEIGHTS,
  BEST_MATCH_MARGIN,
  NEAR_DATE_DAYS,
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

describe("groupReconcileCandidates — derived groups (legacy multi-resident checks)", () => {
  const AP = "LLC-0002"; // Abundant Peace
  // The live case: one physical check, ref 1416149, dated 2026-05-13, paying two
  // residents' invoices; both rows imported with check_group_id NULL.
  const peltier = { id: "p-peltier", amount: 1481.46, payment_date: "2026-05-13", reference_number: "1416149", check_group_id: null, llc_id: AP, resident_id: "r-peltier", method: "check" };
  const golsong = { id: "p-golsong", amount: 1420.07, payment_date: "2026-05-13", reference_number: "1416149", check_group_id: null, llc_id: AP, resident_id: "r-golsong", method: "check" };

  it("derivedGroupKey is (llc | trimmed ref | date) for an ungrouped payment, null otherwise", () => {
    expect(derivedGroupKey(normalizeCandidate({ ...peltier, reference_number: " 1416149 " }, "payment"))).toBe(`${AP}|1416149|2026-05-13`);
    expect(derivedGroupKey(normalizeCandidate({ ...peltier, check_group_id: "g1" }, "payment"))).toBeNull();
    expect(derivedGroupKey(normalizeCandidate({ ...peltier, reference_number: "   " }, "payment"))).toBeNull();
    expect(derivedGroupKey(normalizeCandidate({ ...peltier, reference_number: null }, "payment"))).toBeNull();
    expect(derivedGroupKey(normalizeCandidate({ ...peltier, llc_id: null }, "payment"))).toBeNull();
    expect(derivedGroupKey(normalizeCandidate({ ...peltier, payment_date: null }, "payment"))).toBeNull();
    expect(derivedGroupKey(normalizeCandidate({ id: "t1", amount: 50, reference_number: "1416149", transaction_date: "2026-05-13", llc_id: AP }, "pni"))).toBeNull();
  });

  it("two ungrouped rows sharing (llc, ref, date) form ONE derived group card totalling both", () => {
    const cards = buildReconcileCards({ payments: [peltier, golsong] });
    expect(cards).toHaveLength(1);
    const g = cards[0];
    expect(g.type).toBe("group");
    expect(g.derived).toBe(true);
    expect(g.groupId).toBeNull();
    expect(g.key).toBe(`derived:${AP}|1416149|2026-05-13`);
    expect(g.ref).toBe("1416149");
    expect(g.total).toBe(2901.53);
    expect(g.paymentCount).toBe(2);
    expect(g.pniCount).toBe(0);
    expect(g.paymentIds).toEqual(["p-peltier", "p-golsong"]);
    expect(g.pniIds).toEqual([]);
    expect(g.members.map(m => m.id)).toEqual(["p-peltier", "p-golsong"]);
    // Selection helpers see a derived group exactly like a real one.
    expect(sumSelectedCards(cards, [g.key])).toBe(2901.53);
    expect(collectSelectedIds(cards, [g.key])).toEqual({ paymentIds: ["p-peltier", "p-golsong"], pniIds: [] });
  });

  it("a real check_group_id group is marked derived: false", () => {
    const cards = buildReconcileCards({ payments: [{ ...peltier, check_group_id: "g1" }, { ...golsong, check_group_id: "g1" }] });
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ type: "group", derived: false, groupId: "g1", key: "group:g1", total: 2901.53 });
  });

  it("a row alone under its triple stays a single card, exactly as before", () => {
    const cards = buildReconcileCards({ payments: [peltier, { ...golsong, reference_number: "1416150" }] });
    expect(cards).toHaveLength(2);
    expect(cards.every(c => c.type === "single")).toBe(true);
    expect(cards[0]).toMatchObject({ key: "payment:p-peltier", total: 1481.46 });
    expect(cards[1]).toMatchObject({ key: "payment:p-golsong", total: 1420.07 });
  });

  it("never merges across llc_id", () => {
    const cards = buildReconcileCards({ payments: [peltier, { ...golsong, llc_id: "LLC-0001" }] });
    expect(cards).toHaveLength(2);
    expect(cards.every(c => c.type === "single")).toBe(true);
  });

  it("never merges across payment_date — a repeated check number in a later month is a different check", () => {
    const cards = buildReconcileCards({ payments: [peltier, { ...golsong, payment_date: "2026-06-13" }] });
    expect(cards).toHaveLength(2);
    expect(cards.every(c => c.type === "single")).toBe(true);
  });

  it("never merges rows with a blank or null reference_number that merely share a date", () => {
    const blank = buildReconcileCards({ payments: [{ ...peltier, reference_number: "" }, { ...golsong, reference_number: "  " }] });
    expect(blank).toHaveLength(2);
    expect(blank.every(c => c.type === "single")).toBe(true);
    const nul = buildReconcileCards({ payments: [{ ...peltier, reference_number: null }, { ...golsong, reference_number: null }] });
    expect(nul).toHaveLength(2);
    expect(nul.every(c => c.type === "single")).toBe(true);
  });

  it("never merges rows with no llc_id together, even when ref and date match", () => {
    const cards = buildReconcileCards({ payments: [{ ...peltier, llc_id: null }, { ...golsong, llc_id: null }] });
    expect(cards).toHaveLength(2);
    expect(cards.every(c => c.type === "single")).toBe(true);
  });

  it("matches on the trimmed reference, so ' 1416149' and '1416149' are the same check", () => {
    const cards = buildReconcileCards({ payments: [{ ...peltier, reference_number: " 1416149" }, { ...golsong, reference_number: "1416149 " }] });
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ type: "group", derived: true, ref: "1416149", total: 2901.53 });
  });

  it("never pulls a PNI row into a derived group, even with the same ref, date and LLC", () => {
    const pniRow = { id: "t-1", amount: 25, reference_number: "1416149", transaction_date: "2026-05-13", llc_id: AP, txn_type: "deposit" };
    const cards = buildReconcileCards({ payments: [peltier, golsong], pniTransactions: [pniRow] });
    expect(cards).toHaveLength(2);
    const g = cards.find(c => c.type === "group");
    expect(g.derived).toBe(true);
    expect(g.total).toBe(2901.53);
    expect(g.pniCount).toBe(0);
    expect(cards.find(c => c.type === "single")).toMatchObject({ kind: "pni", key: "pni:t-1", total: 25 });
  });

  it("a PNI row joins a group ONLY through a real check_group_id", () => {
    const pniRow = { id: "t-1", amount: 25, reference_number: "1416149", transaction_date: "2026-05-13", llc_id: AP, check_group_id: "g1" };
    const cards = buildReconcileCards({
      payments: [{ ...peltier, check_group_id: "g1" }, { ...golsong, check_group_id: "g1" }],
      pniTransactions: [pniRow],
    });
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ derived: false, pniCount: 1, paymentCount: 2, total: 2926.53 });
  });

  it("a recorded check_group_id always wins over the triple: a grouped row never joins a derived group", () => {
    // Three rows share the triple, but one already belongs to a real group.
    const cards = buildReconcileCards({
      payments: [peltier, golsong, { id: "p-3", amount: 10, payment_date: "2026-05-13", reference_number: "1416149", llc_id: AP, check_group_id: "g9" }],
    });
    expect(cards).toHaveLength(2);
    expect(cards.find(c => c.derived)).toMatchObject({ total: 2901.53, paymentIds: ["p-peltier", "p-golsong"] });
    expect(cards.find(c => !c.derived)).toMatchObject({ groupId: "g9", total: 10 });
  });

  it("keeps separate derived groups separate and preserves first-appearance order", () => {
    const cards = buildReconcileCards({
      payments: [
        { ...peltier, id: "a1", reference_number: "2002" },
        { ...peltier, id: "a2", reference_number: "1001" },
        { ...peltier, id: "a3", reference_number: "2002" },
        { ...peltier, id: "a4", reference_number: "1001" },
      ],
    });
    expect(cards.map(c => c.ref)).toEqual(["2002", "1001"]);
    expect(cards.map(c => c.paymentIds)).toEqual([["a1", "a3"], ["a2", "a4"]]);
  });

  // ── Physical checks ONLY ────────────────────────────────────────────────────
  // A shared reference on one date means "one piece of paper" only for a check.
  // For ACH the reference is a bank account number or a Bill.com batch id that
  // many separate transfers share, so inferring a group there merges money that
  // arrived as separate deposits.

  describe("derived groups form for physical checks only", () => {
    // The live over-merge: three MasterCare ACH payments to Mary McCracken, all
    // 2026-01-12, all $4,356.46, all ref "Acct 1364" (an ACCOUNT number), same
    // LLC. The bank shows three separate $4,356.46 deposits that day.
    const mccracken = (id) => ({
      id, amount: 4356.46, payment_date: "2026-01-12", reference_number: "Acct 1364",
      check_group_id: null, llc_id: AP, resident_id: "r-mccracken", method: "ach",
    });
    const mccrackenRows = [mccracken("m1"), mccracken("m2"), mccracken("m3")];

    it("three same-day ACH rows sharing an account-number reference stay three single cards, never one $13,069.38 group", () => {
      const cards = buildReconcileCards({ payments: mccrackenRows });
      expect(cards).toHaveLength(3);
      expect(cards.every(c => c.type === "single")).toBe(true);
      expect(cards.map(c => c.total)).toEqual([4356.46, 4356.46, 4356.46]);
      expect(cards.map(c => c.key)).toEqual(["payment:m1", "payment:m2", "payment:m3"]);
      expect(cards.some(c => c.total === 13069.38)).toBe(false);
    });

    it("each McCracken single card is an exact match for its own $4,356.46 deposit", () => {
      const deposit = { amount: 4356.46, transaction_date: "2026-01-12", check_number: null };
      const ranked = rankReconcileCards(buildReconcileCards({ payments: mccrackenRows }), deposit);
      expect(ranked).toHaveLength(3);
      expect(ranked.every(r => r.exactAmount && r.dayGap === 0)).toBe(true);
      // Each is at most the deposit, so the "this amount or smaller" narrowing keeps all three visible.
      expect(ranked.every(r => isAtMostDeposit(r.card, deposit))).toBe(true);
    });

    it("derivedGroupKey is null for every ACH row, even a numeric reference", () => {
      expect(derivedGroupKey(normalizeCandidate(mccracken("m1"), "payment"))).toBeNull();
      expect(derivedGroupKey(normalizeCandidate({ ...mccracken("m1"), reference_number: "1416149" }, "payment"))).toBeNull();
    });

    it("method 'check' with reference 1416149 still groups — the original Peltier/Golsong case", () => {
      expect(peltier.method).toBe("check");
      const cards = buildReconcileCards({ payments: [peltier, golsong] });
      expect(cards).toHaveLength(1);
      expect(cards[0]).toMatchObject({ type: "group", derived: true, ref: "1416149", total: 2901.53, paymentIds: ["p-peltier", "p-golsong"] });
    });

    it("method 'check' with a non-numeric reference does not group", () => {
      for (const ref of ["QB Payments 251539", "996XRSOZI15B5NL", "P26080402 - 3944280", "Acct 1364", "1416149A", "14 16149"]) {
        const cards = buildReconcileCards({ payments: [{ ...peltier, reference_number: ref }, { ...golsong, reference_number: ref }] });
        expect(cards, ref).toHaveLength(2);
        expect(cards.every(c => c.type === "single"), ref).toBe(true);
        expect(derivedGroupKey(normalizeCandidate({ ...peltier, reference_number: ref }, "payment")), ref).toBeNull();
      }
    });

    it("method credit_card, other, ach, intercompany, or null with a numeric reference does not group", () => {
      for (const method of ["credit_card", "other", "ach", "intercompany", null, undefined]) {
        const cards = buildReconcileCards({ payments: [{ ...peltier, method }, { ...golsong, method }] });
        expect(cards, String(method)).toHaveLength(2);
        expect(cards.every(c => c.type === "single"), String(method)).toBe(true);
        expect(derivedGroupKey(normalizeCandidate({ ...peltier, method }, "payment")), String(method)).toBeNull();
      }
    });

    it("a numeric reference of 2 or 11 characters does not group; 3 and 10 do (boundary)", () => {
      const pair = (ref) => buildReconcileCards({ payments: [{ ...peltier, reference_number: ref }, { ...golsong, reference_number: ref }] });
      expect(pair("12").every(c => c.type === "single")).toBe(true);
      expect(pair("12345678901").every(c => c.type === "single")).toBe(true);
      expect(pair("123")).toHaveLength(1);
      expect(pair("123")[0]).toMatchObject({ type: "group", derived: true, ref: "123" });
      expect(pair("1234567890")).toHaveLength(1);
      expect(pair("1234567890")[0]).toMatchObject({ type: "group", derived: true, ref: "1234567890" });
      expect(looksLikeCheckNumber("12")).toBe(false);
      expect(looksLikeCheckNumber("123")).toBe(true);
      expect(looksLikeCheckNumber("1234567890")).toBe(true);
      expect(looksLikeCheckNumber("12345678901")).toBe(false);
      expect(looksLikeCheckNumber("")).toBe(false);
      expect(looksLikeCheckNumber(null)).toBe(false);
      expect(looksLikeCheckNumber(1416149)).toBe(false); // must be the trimmed string
    });

    it("a real check_group_id still groups regardless of method or reference shape", () => {
      const cards = buildReconcileCards({
        payments: [
          { ...mccracken("m1"), check_group_id: "g-real" },
          { ...mccracken("m2"), check_group_id: "g-real", method: "credit_card", reference_number: "QB Payments 251539" },
        ],
      });
      expect(cards).toHaveLength(1);
      expect(cards[0]).toMatchObject({ type: "group", derived: false, groupId: "g-real", total: 8712.92, paymentIds: ["m1", "m2"] });
    });
  });

  it("scores a derived group on its TOTAL and newest member date, like any group", () => {
    const deposit = { amount: 2901.53, transaction_date: "2026-05-13", check_number: null };
    const ranked = rankReconcileCards(buildReconcileCards({ payments: [peltier, golsong] }), deposit);
    expect(ranked).toHaveLength(1);
    expect(ranked[0].exactAmount).toBe(true);
    expect(ranked[0].dayGap).toBe(0);
    expect(ranked[0].date).toBe("2026-05-13");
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
    ["cash-not-deposited (never reaches the bank)", { cash_not_deposited: true }],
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

  // The live leak: Daniel Sloan's $124.83 Legacy Lane (LLC-0006) reimbursement,
  // written with llc_id NULL, was offered on an Abundant Peace (LLC-0002)
  // deposit. A row that cannot be attributed to a company is EXCLUDED from a
  // scoped list, never offered with a badge.
  it("EXCLUDES an unattributed (null / blank llc_id) row when scoped — not a wildcard", () => {
    expect(pniMatchesLlcScope({ llc_id: null }, "LLC-0002")).toBe(false);
    expect(pniMatchesLlcScope({ llc_id: "" }, "LLC-0002")).toBe(false);
    expect(pniMatchesLlcScope({ llc_id: "   " }, "LLC-0002")).toBe(false);
    expect(pniMatchesLlcScope({}, "LLC-0002")).toBe(false);
    expect(pniMatchesLlcScope(null, "LLC-0002")).toBe(false);
  });

  it("drops the Sloan row from an LLC-0002 deposit once it carries its real LLC", () => {
    const sloan = { id: "t-sloan", llc_id: "LLC-0006", amount: 124.83, transaction_date: "2026-06-05", reference_number: "1419411" };
    expect(pniMatchesLlcScope(sloan, "LLC-0002")).toBe(false);
    expect(pniMatchesLlcScope(sloan, "LLC-0006")).toBe(true);
  });

  it("keeps everything when the scope is cleared (All LLCs) — including unattributed rows", () => {
    expect(pniMatchesLlcScope({ llc_id: "LLC-0007" }, undefined)).toBe(true);
    expect(pniMatchesLlcScope({ llc_id: "LLC-0007" }, null)).toBe(true);
    expect(pniMatchesLlcScope({ llc_id: null }, undefined)).toBe(true);
  });
});

// ── Relevance scoring / ranking ─────────────────────────────────────────────
// The live failure this replaces: Reconcile on a $270.43 deposit dated
// 2026-03-16 (Golden Heritage) showed 156 candidate rows led by 2026-07
// payments, while the one correct row — a $270.43 PNI reimbursement for William
// Echols dated 2026-03-16 — sat far down the list. Pool: 137 unlinked payments
// + 19 unlinked PNI rows.
const GH_DEPOSIT = { amount: 270.43, transaction_date: "2026-03-16", check_number: null };

const pni = (over = {}) => ({
  id: "t-echols", amount: 270.43, transaction_date: "2026-03-16",
  resident_id: "r-echols", txn_type: "deposit", ...over,
});
const pay = (over = {}) => ({
  id: "p1", amount: 500, payment_date: "2026-07-15", resident_id: "r2", ...over,
});

describe("scoreReconcileRow", () => {
  it("scores the exact same-day row highest (exact amount + in-window, no distance penalty)", () => {
    const s = scoreReconcileRow({ amount: 270.43, ref: null, date: "2026-03-16" }, GH_DEPOSIT);
    expect(s.exactAmount).toBe(true);
    expect(s.dayGap).toBe(0);
    expect(s.datedWindow).toBe(true);
    expect(s.score).toBe(RECONCILE_WEIGHTS.exactAmount + RECONCILE_WEIGHTS.datedWindow);
  });

  it("keeps the original three terms intact — exact + check# + same-day", () => {
    const s = scoreReconcileRow(
      { amount: 270.43, ref: "8842", date: "2026-03-16" },
      { ...GH_DEPOSIT, check_number: "8842" },
    );
    expect(s.checkMatch).toBe(true);
    expect(s.score).toBe(
      RECONCILE_WEIGHTS.exactAmount + RECONCILE_WEIGHTS.checkMatch + RECONCILE_WEIGHTS.datedWindow,
    );
  });

  it("penalises distance uncapped, one point per day", () => {
    const near = scoreReconcileRow({ amount: 999, ref: null, date: "2026-03-15" }, GH_DEPOSIT);
    const far = scoreReconcileRow({ amount: 999, ref: null, date: "2026-07-15" }, GH_DEPOSIT);
    expect(far.dayGap).toBe(-121);
    expect(far.score).toBe(-121);       // no positives: over-amount, outside the window
    expect(near.score).toBeGreaterThan(far.score);
  });

  it("credits a row smaller than the deposit as a possible part of a sum", () => {
    const s = scoreReconcileRow({ amount: 150, ref: null, date: "2026-03-16" }, GH_DEPOSIT);
    expect(s.subAmount).toBe(true);
    expect(s.exactAmount).toBe(false);
  });

  it("does not credit a row larger than the deposit — it can never be part of an exact sum", () => {
    expect(scoreReconcileRow({ amount: 500, ref: null, date: "2026-03-16" }, GH_DEPOSIT).subAmount).toBe(false);
  });

  it("does not double-count an exact row as a sub-amount", () => {
    expect(scoreReconcileRow({ amount: 270.43, ref: null, date: "2026-03-16" }, GH_DEPOSIT).subAmount).toBe(false);
  });

  it("ranks a same-week non-exact row above a four-month-old one", () => {
    const sameWeek = scoreReconcileRow({ amount: 150, ref: null, date: "2026-03-18" }, GH_DEPOSIT);
    const monthsOld = scoreReconcileRow({ amount: 150, ref: null, date: "2026-07-15" }, GH_DEPOSIT);
    expect(sameWeek.score).toBeGreaterThan(monthsOld.score);
  });

  it("survives a missing or unparseable date", () => {
    const s = scoreReconcileRow({ amount: 270.43, ref: null, date: null }, GH_DEPOSIT);
    expect(s.dayGap).toBeNull();
    expect(s.score).toBe(RECONCILE_WEIGHTS.exactAmount);
  });
});

describe("reconcileCardDate / scoreReconcileCard", () => {
  it("uses the NEWEST member date on a group card", () => {
    const [card] = buildReconcileCards({
      payments: [
        pay({ id: "a", amount: 100, payment_date: "2026-03-10", check_group_id: "g1" }),
        pay({ id: "b", amount: 170.43, payment_date: "2026-03-16", check_group_id: "g1" }),
      ],
    });
    expect(reconcileCardDate(card)).toBe("2026-03-16");
  });

  it("scores a GROUP off its total, so it competes with a single row on equal footing", () => {
    const [group] = buildReconcileCards({
      payments: [
        pay({ id: "a", amount: 100, payment_date: "2026-03-16", check_group_id: "g1" }),
        pay({ id: "b", amount: 170.43, payment_date: "2026-03-16", check_group_id: "g1" }),
      ],
    });
    const s = scoreReconcileCard(group, GH_DEPOSIT);
    expect(group.total).toBe(270.43);
    expect(s.exactAmount).toBe(true);   // neither member alone is exact; the group is
    expect(s.score).toBe(RECONCILE_WEIGHTS.exactAmount + RECONCILE_WEIGHTS.datedWindow);
  });
});

describe("rankReconcileCards", () => {
  it("puts the Echols PNI row first, ahead of newer July payments", () => {
    const cards = buildReconcileCards({
      payments: [
        pay({ id: "p-jul-1", amount: 500, payment_date: "2026-07-15" }),
        pay({ id: "p-jul-2", amount: 1200, payment_date: "2026-07-28" }),
      ],
      pniTransactions: [pni()],
    });
    const ranked = rankReconcileCards(cards, GH_DEPOSIT);
    expect(ranked[0].card.key).toBe("pni:t-echols");
    expect(ranked[0].exactAmount).toBe(true);
  });

  it("breaks a score tie with the smaller absolute date gap", () => {
    const cards = buildReconcileCards({
      payments: [
        pay({ id: "p-far", amount: 270.43, payment_date: "2026-03-06" }),   // 10 days before
        pay({ id: "p-near", amount: 270.43, payment_date: "2026-03-14" }),  // 2 days before
      ],
    });
    const ranked = rankReconcileCards(cards, GH_DEPOSIT);
    expect(ranked[0].card.key).toBe("payment:p-near");
  });

  it("returns [] for an empty pool", () => {
    expect(rankReconcileCards([], GH_DEPOSIT)).toEqual([]);
    expect(rankReconcileCards(undefined, GH_DEPOSIT)).toEqual([]);
  });
});

describe("bestReconcileCard", () => {
  it("surfaces the Echols row as the single best match", () => {
    const cards = buildReconcileCards({
      payments: [pay({ id: "p-jul", amount: 500, payment_date: "2026-07-15" })],
      pniTransactions: [pni()],
    });
    const best = bestReconcileCard(rankReconcileCards(cards, GH_DEPOSIT));
    expect(best?.card.key).toBe("pni:t-echols");
  });

  it("shows NO best match when two cards are the same amount on the same day", () => {
    const cards = buildReconcileCards({
      payments: [
        pay({ id: "p-a", amount: 270.43, payment_date: "2026-03-16" }),
        pay({ id: "p-b", amount: 270.43, payment_date: "2026-03-16" }),
      ],
    });
    expect(bestReconcileCard(rankReconcileCards(cards, GH_DEPOSIT))).toBeNull();
  });

  it("shows no best match when the runner-up is within the margin", () => {
    const ranked = [
      { card: { key: "a" }, score: 120 },
      { card: { key: "b" }, score: 120 - BEST_MATCH_MARGIN },  // exactly the margin => not clear enough
    ];
    expect(bestReconcileCard(ranked)).toBeNull();
  });

  it("surfaces a best match once the runner-up is beyond the margin", () => {
    const ranked = [
      { card: { key: "a" }, score: 120 },
      { card: { key: "b" }, score: 120 - BEST_MATCH_MARGIN - 1 },
    ];
    expect(bestReconcileCard(ranked)?.card.key).toBe("a");
  });

  it("shows no best match when nothing reaches the threshold", () => {
    const cards = buildReconcileCards({ payments: [pay({ id: "p", amount: 12, payment_date: "2026-03-16" })] });
    expect(bestReconcileCard(rankReconcileCards(cards, GH_DEPOSIT))).toBeNull();
  });
});

describe("narrowing predicates", () => {
  const [nearCard] = buildReconcileCards({ payments: [pay({ id: "n", amount: 10, payment_date: "2026-03-16" })] });
  const [farCard] = buildReconcileCards({ payments: [pay({ id: "f", amount: 10, payment_date: "2026-07-15" })] });

  it("isNearDepositDate keeps rows inside the window and drops rows outside it", () => {
    expect(isNearDepositDate(nearCard, GH_DEPOSIT)).toBe(true);
    expect(isNearDepositDate(farCard, GH_DEPOSIT)).toBe(false);
  });

  it("isNearDepositDate holds the boundary exactly", () => {
    const [edge] = buildReconcileCards({ payments: [pay({ id: "e", amount: 10, payment_date: "2026-01-30" })] });
    expect(reconcileCardDate(edge)).toBe("2026-01-30");
    expect(isNearDepositDate(edge, GH_DEPOSIT, NEAR_DATE_DAYS)).toBe(true);   // 45 days
    expect(isNearDepositDate(edge, GH_DEPOSIT, 44)).toBe(false);
  });

  it("isNearDepositDate keeps an undated row — no evidence on which to narrow it away", () => {
    const [undated] = buildReconcileCards({ payments: [pay({ id: "u", amount: 10, payment_date: null })] });
    expect(isNearDepositDate(undated, GH_DEPOSIT)).toBe(true);
  });

  it("isAtMostDeposit drops only cards LARGER than the deposit", () => {
    expect(isAtMostDeposit({ total: 270.43 }, GH_DEPOSIT)).toBe(true);   // exact stays
    expect(isAtMostDeposit({ total: 100 }, GH_DEPOSIT)).toBe(true);
    // A fraction over still satisfies the penny-tolerant reconcile gate, so it
    // must stay visible rather than be narrowed out of reach.
    expect(isAtMostDeposit({ total: 270.44 }, GH_DEPOSIT)).toBe(true);
    expect(isAtMostDeposit({ total: 270.5 }, GH_DEPOSIT)).toBe(false);
    expect(isAtMostDeposit({ total: 500 }, GH_DEPOSIT)).toBe(false);
  });
});
