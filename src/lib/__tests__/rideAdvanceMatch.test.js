// Lyft/Uber ride advances — the matcher, pinned against the hand-reviewed set.
//
// The fixture below is REAL production data, read from Supabase on 2026-11-23:
// every ride deduction on file (26 rows, including the three written-off ones)
// and every Lyft/Uber debit whose amount could pair with one of them (37 rows).
// Names and ids are shortened; amounts, dates, descriptions, `applied` and
// `status` are verbatim, because those are the only fields the rule reads.
//
// It exists so the single most important property is a test and not a memory:
// the matcher must find the 15 matches a person reviewed and agreed to
// ($377.12), plus the one still in the coding queue, and nothing else.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  NO_DEDUCTION_NOTE,
  RIDE_WINDOW_DAYS_AFTER,
  RIDE_WINDOW_DAYS_BEFORE,
  TRANSPORTATION_CODE,
  WORKER_ADVANCE_CODE,
  allocationCategoryCode,
  buildRideSuggestion,
  categoryIdByCode,
  chargeDateInWindow,
  findRideChargesForDeduction,
  findRideDeductionsForCharge,
  isRideChargeDescription,
  isRideChargeTransaction,
  isRideDeduction,
  isWrittenOffDeduction,
  linkedRideDeduction,
  rideChargeLink,
  rideChargeLinkLabel,
  rideDeductionIsLinked,
  workerNameAmbiguity,
  workerNameKey,
} from "@/lib/rideAdvanceMatch";

const WILLIAMS_SR = "20d8a7d6";
const TORIKA = "33012596";

/** Shorthand for a ride deduction row. */
const ded = (id, staff_id, period_start, period_end, amount, applied, description, extra = {}) => ({
  id,
  staff_id,
  adjustment_type: "deduction",
  period_start,
  period_end,
  amount,
  applied,
  description,
  llc_id: "LLC-0010",
  ...extra,
});

/** Shorthand for a ride charge row. */
const chg = (id, transaction_date, amount, status, description = "LYFT *STANDARD 1 LYFT.COM CA") => ({
  id,
  transaction_date,
  amount,
  direction: "debit",
  status,
  description: `PURCHASE AUTHORIZED ON ${transaction_date.slice(5)} ${description}`,
  llc_id: "LLC-0011",
});

const R = "Lyft/Uber ride";

// ── The real population, 2026-11-23 ───────────────────────────────────────
const DEDUCTIONS = [
  ded("b3f20256", TORIKA, "2026-08-22", "2026-09-04", -22.92, true, `${R} — approved`),
  ded("96bc549e", "1d4790e7", "2026-09-05", "2026-09-18", -52.96, true, `${R} — agreed`),
  ded("5a8801c9", WILLIAMS_SR, "2026-09-19", "2026-10-02", -20.89, true, `${R} — agree to deduct`),
  ded("f62a3de6", "59db01af", "2026-08-22", "2026-09-04", -26.97, true, `${R} — approved`),
  ded("1c50c348", "59db01af", "2026-08-22", "2026-09-04", -27.99, true, `${R} — approved`),
  ded("fac53a1c", "1d4790e7", "2026-09-19", "2026-10-02", -52.95, false, `${R} — to be deducted`),
  ded("2171cb71", "f80c75f9", "2026-08-22", "2026-09-04", -30.93, true, `${R} — home 11 to 19`),
  ded("5f4b62a0", TORIKA, "2026-10-03", "2026-10-16", -21.94, true, `${R} — 11 to 21`),
  ded("625f18ab", TORIKA, "2026-09-05", "2026-09-18", -20.91, true, `${R} — to home 21`),
  ded("4600df3f", "f80c75f9", "2026-10-03", "2026-10-16", -27.97, true, R),
  ded("54dc1073", TORIKA, "2026-09-19", "2026-10-02", -22.91, true, `${R} — she agreed`),
  ded("e3b44a04", TORIKA, "2026-09-19", "2026-10-02", -21.92, true, `${R} — deducted`),
  ded("ce0a8cbb", "905ba8e4", "2026-09-19", "2026-10-02", -20.17, true, `${R} — agreed`),
  ded("b034d154", TORIKA, "2026-09-19", "2026-10-02", -48.91, true, `${R} — #21 to #11`),
  ded("fe1968d9", WILLIAMS_SR, "2026-09-19", "2026-10-02", -13.49, true, `${R} — home 11 to 25`),
  ded("1634100d", WILLIAMS_SR, "2026-09-19", "2026-10-02", -20.92, true, `${R} — 15 to 16`),
  ded("5d5d89b8", WILLIAMS_SR, "2026-09-19", "2026-10-02", -19.8, true, R),
  ded("04d65dbb", WILLIAMS_SR, "2026-09-19", "2026-10-02", -20.62, true, `${R} — 24 to 6`),
  ded("f3f077bb", WILLIAMS_SR, "2026-10-03", "2026-10-16", -30.95, true, R),
  ded("f898e7c0", WILLIAMS_SR, "2026-10-17", "2026-10-30", -14.92, true, R),
  ded("1f158e14", WILLIAMS_SR, "2026-10-17", "2026-10-30", -25.18, true, R),
  ded("db1446cf", WILLIAMS_SR, "2026-10-17", "2026-10-30", -27.93, true, R),
  ded("0eb04847", WILLIAMS_SR, "2026-10-17", "2026-10-30", -12.72, true, R),
  // The three written off on 2026-08-05. NOTE the wording: none of them starts
  // "Lyft/Uber ride", which is exactly why the exclusion keys on WRITTEN OFF.
  ded("a4cad5cb", "dbd6f694", "2026-07-11", "2026-07-24", -26.96, true,
    "Lyft ride paid by SSC on her behalf - deduct from payout | WRITTEN OFF 2026-08-05 by owner decision."),
  ded("42cf09e3", TORIKA, "2026-07-11", "2026-07-24", -11.95, true,
    "Lyft 7/12 (paid by SSC) | WRITTEN OFF 2026-08-05 by owner decision."),
  ded("2e7f213b", WILLIAMS_SR, "2026-07-11", "2026-07-24", -14.97, true,
    "Lyft 7/12 (paid by SSC) | WRITTEN OFF 2026-08-05 by owner decision."),
];

const PROOF_CHARGE_ID = "f5c3c023";

const CHARGES = [
  chg("0435d532", "2026-10-21", 27.93, "pending_coding"),
  chg("75397c85", "2026-10-28", 21.92, "pending_coding"),
  chg("02ae82ff", "2026-07-21", 26.96, "coded"),
  chg("17c80504", "2026-07-13", 11.95, "coded"),
  chg("56a876b2", "2026-07-13", 14.97, "coded"),
  chg("8bb04939", "2026-06-10", 26.96, "coded"),
  chg("965c0a9c", "2026-01-12", 21.94, "coded"),
  chg("79849dcd", "2026-05-21", 30.95, "coded", "Uber Technologies, Inc Wilmington DE"),
  chg("6381bcff", "2026-08-25", 26.97, "coded"),
  chg("d2c5d92b", "2026-08-28", 27.99, "coded"),
  chg("86ab6c06", "2026-08-25", 22.92, "coded"),
  chg("0ba0a3b2", "2026-08-12", 22.92, "coded"),
  chg("a165d46f", "2026-07-21", 22.92, "coded"),
  chg("7be0aa7b", "2026-05-21", 20.92, "coded"),
  chg("43f15dac", "2026-05-01", 21.94, "coded"),
  chg("5d7c4d3d", "2026-04-30", 27.97, "coded"),
  chg("98b1ba2f", "2026-04-20", 11.95, "coded"),
  chg("81b9ab47", "2026-04-10", 22.92, "coded"),
  chg("2bd859a7", "2026-10-26", 27.93, "pending_coding"),
  chg(PROOF_CHARGE_ID, "2026-10-27", 12.72, "pending_coding"),
  chg("7000f215", "2026-10-13", 22.91, "pending_coding"),
  chg("77afe3bd", "2026-10-06", 30.95, "coded"),
  chg("e213e981", "2026-09-28", 20.62, "coded"),
  chg("95858f0b", "2026-09-21", 20.92, "coded"),
  chg("b8f44af7", "2026-10-13", 27.97, "coded"),
  chg("1ec6f705", "2026-09-15", 21.92, "coded"),
  chg("fc732413", "2026-09-08", 30.93, "coded"),
  chg("d6ede80e", "2026-09-28", 19.8, "coded"),
  chg("4b584767", "2026-09-22", 22.91, "coded"),
  chg("cd39608b", "2026-10-06", 21.94, "coded"),
  chg("98f12077", "2026-10-05", 48.91, "coded"),
  chg("09b0496d", "2026-09-28", 13.49, "coded"),
  chg("4cbbf01a", "2026-09-15", 52.95, "coded"),
  chg("5fe8cdcc", "2026-09-01", 22.92, "coded"),
  chg("d63fc0f0", "2026-09-21", 20.89, "coded"),
  chg("35decfb6", "2026-09-09", 20.91, "coded"),
  chg("9e0f1291", "2026-11-09", 21.92, "pending_coding"),
];

/** Every charge whose suggestion is a clean, mutually-unique single match. */
function uniqueMatches(deductions = DEDUCTIONS, charges = CHARGES) {
  return charges
    .map((charge) => ({ charge, s: buildRideSuggestion({ charge, deductions, charges }) }))
    .filter(({ s }) => s.kind === "one");
}

describe("the reviewed match set (real data, 2026-11-23)", () => {
  it("finds exactly the 15 already-coded matches, totalling $377.12", () => {
    const coded = uniqueMatches().filter(({ charge }) => charge.status === "coded");
    expect(coded).toHaveLength(15);
    const total = coded.reduce((sum, { s }) => sum + Math.abs(s.deduction.amount), 0);
    expect(Number(total.toFixed(2))).toBe(377.12);
  });

  it("splits those 15 across the four workers as reviewed (2 / 2 / 5 / 6)", () => {
    const byWorker = {};
    for (const { charge, s } of uniqueMatches()) {
      if (charge.status !== "coded") continue;
      byWorker[s.deduction.staff_id] = (byWorker[s.deduction.staff_id] || 0) + 1;
    }
    expect(byWorker["59db01af"]).toBe(2); // Deaja Malcolm
    expect(byWorker["f80c75f9"]).toBe(2); // Mereisi Tubetabua
    expect(byWorker[TORIKA]).toBe(5); // Torika Cowa
    expect(byWorker[WILLIAMS_SR]).toBe(6); // Donnovan Williams Sr, coded only
  });

  it("finds one further match — the charge still in the coding queue — and no more", () => {
    const all = uniqueMatches();
    expect(all).toHaveLength(16);
    const uncoded = all.filter(({ charge }) => charge.status !== "coded");
    expect(uncoded).toHaveLength(1);
    expect(uncoded[0].charge.id).toBe(PROOF_CHARGE_ID);
    const total = all.reduce((sum, { s }) => sum + Math.abs(s.deduction.amount), 0);
    expect(Number(total.toFixed(2))).toBe(389.84);
  });

  it("never pairs one deduction with two charges, or one charge with two deductions", () => {
    const all = uniqueMatches();
    expect(new Set(all.map(({ s }) => s.deduction.id)).size).toBe(all.length);
    expect(new Set(all.map(({ charge }) => charge.id)).size).toBe(all.length);
  });
});

describe("the proof case: $12.72 on 2026-10-27", () => {
  const charge = CHARGES.find((c) => c.id === PROOF_CHARGE_ID);

  it("suggests Donnovan Williams Sr's 10/17-10/30 deduction, ready to confirm", () => {
    const s = buildRideSuggestion({ charge, deductions: DEDUCTIONS, charges: CHARGES });
    expect(s.kind).toBe("one");
    expect(s.deduction.id).toBe("0eb04847");
    expect(s.deduction.staff_id).toBe(WILLIAMS_SR);
    expect(s.deduction.amount).toBe(-12.72);
    expect(s.deduction.period_start).toBe("2026-10-17");
  });

  it("stops suggesting it once the link is recorded, and reports it as linked instead", () => {
    const after = DEDUCTIONS.map((d) =>
      d.id === "0eb04847" ? { ...d, ride_bank_transaction_id: PROOF_CHARGE_ID } : d
    );
    // Against the charge it was linked to: read-only confirmation, not an offer.
    const own = buildRideSuggestion({ charge, deductions: after, charges: CHARGES });
    expect(own.kind).toBe("linked");
    expect(own.deduction.id).toBe("0eb04847");

    // Against every other ride charge: never offered again, anywhere.
    for (const other of CHARGES) {
      if (other.id === PROOF_CHARGE_ID) continue;
      const s = buildRideSuggestion({ charge: other, deductions: after, charges: CHARGES });
      const offered = [s.deduction, ...s.candidates.map((c) => c.deduction)].filter(Boolean);
      expect(offered.some((d) => d.id === "0eb04847")).toBe(false);
    }
  });

  it("leaves the other 15 links untouched when this one is added", () => {
    const after = DEDUCTIONS.map((d) =>
      d.id === "0eb04847" ? { ...d, ride_bank_transaction_id: PROOF_CHARGE_ID } : d
    );
    const coded = uniqueMatches(after).filter(({ charge: c }) => c.status === "coded");
    expect(coded).toHaveLength(15);
  });
});

describe("written-off deductions are never suggested", () => {
  it("recognises the write-off marker on all three, despite their older wording", () => {
    for (const id of ["a4cad5cb", "42cf09e3", "2e7f213b"]) {
      const row = DEDUCTIONS.find((d) => d.id === id);
      expect(isWrittenOffDeduction(row)).toBe(true);
      expect(isRideDeduction(row)).toBe(false);
      // The guard that matters: a prefix filter would NOT have caught these.
      expect(row.description.startsWith("Lyft/Uber ride")).toBe(false);
    }
  });

  it("offers nothing against the charges that match them exactly", () => {
    // $11.95 on 07/13 and $14.97 on 07/13 pair on amount and date with the
    // written-off July deductions, and must still come back empty.
    for (const chargeId of ["17c80504", "56a876b2", "02ae82ff"]) {
      const charge = CHARGES.find((c) => c.id === chargeId);
      const s = buildRideSuggestion({ charge, deductions: DEDUCTIONS, charges: CHARGES });
      expect(s.kind).toBe("none");
      expect(s.candidates).toHaveLength(0);
      expect(s.waiting).toHaveLength(0);
    }
  });
});

describe("Direct Pay payout memos are not ride charges", () => {
  // All seven real forms. Three say "adv"; keying the exclusion on that word
  // would have let the other four into the candidate pool.
  const MEMOS = [
    "WF Direct Pay-Payment- Pay period 10/03/26-10/16/26 Lyft adv -$30.95-Tran ID DPAAAVJM4N",
    "WF Direct Pay-Payment- Pay period 10/03/26-10/16/26 lyft adv-$21.94 -Tran ID DPAAAVLXEL",
    "WF Direct Pay-Payment- Pay period 10/03/26-10/16/26 -27.97 Lyft adv-Tran ID DPAAAVQN6Y",
    "WF Direct Pay-Payment- Pay period 07/11/26-07/24/26-11.95 Lyft Dedct-Tran ID DPAAASQ98L",
    "WF Direct Pay-Payment- Pay period 9/19-10/02/26 -$48.91 lyft deductn-Tran ID DPAAAU1Q4F",
    "WF Direct Pay-Payment- Pay period 9/19-10/02/26 -$55.30 lyft deductn-Tran ID DPAAAU1QZP",
    "WF Direct Pay-Payment- Payperiod 09/19/26-10/02/26 Lyft rides 40.42-Tran ID DPAAAU4RDK",
  ];

  it("excludes every one of them", () => {
    for (const description of MEMOS) {
      expect(isRideChargeDescription(description)).toBe(false);
      expect(isRideChargeTransaction({ direction: "debit", amount: 1089.05, description })).toBe(false);
    }
  });

  it("would have let four of the seven through on an 'adv' rule", () => {
    expect(MEMOS.filter((m) => /adv/i.test(m))).toHaveLength(3);
  });

  it("offers nothing for a payout memo even when its amount matches a deduction", () => {
    const memo = {
      id: "memo-1",
      direction: "debit",
      amount: 12.72,
      transaction_date: "2026-10-27",
      status: "pending_coding",
      description: MEMOS[0],
    };
    const s = buildRideSuggestion({ charge: memo, deductions: DEDUCTIONS, charges: CHARGES });
    expect(s.kind).toBe("not_a_ride");
  });

  it("still accepts a real ride charge, Lyft or Uber", () => {
    expect(isRideChargeDescription("PURCHASE AUTHORIZED ON 10/25 LYFT *STANDARD 1 LYFT.COM CA")).toBe(true);
    expect(isRideChargeDescription("PURCHASE AUTHORIZED ON 05/20 Uber Technologies, Inc")).toBe(true);
    expect(isRideChargeDescription("PURCHASE WALMART")).toBe(false);
  });

  it("ignores credits — a refund is not a ride charge", () => {
    expect(isRideChargeTransaction({ direction: "credit", description: "LYFT refund" })).toBe(false);
  });
});

describe("uniqueness must hold in BOTH directions", () => {
  // Donnovan Williams Sr: one $27.93 deduction, two $27.93 charges (10/21, 10/26).
  it("does not pre-fill a lone candidate that also fits another charge", () => {
    for (const chargeId of ["0435d532", "2bd859a7"]) {
      const charge = CHARGES.find((c) => c.id === chargeId);
      const s = buildRideSuggestion({ charge, deductions: DEDUCTIONS, charges: CHARGES });
      expect(s.kind).toBe("contested");
      expect(s.candidates).toHaveLength(1);
      expect(s.candidates[0].deduction.id).toBe("db1446cf");
      // And it names the other charge it could belong to.
      expect(s.candidates[0].alsoFits).toHaveLength(1);
      expect(s.candidates[0].alsoFits[0].id).not.toBe(chargeId);
    }
  });

  it("awarding a contested deduction to one charge removes it from the other", () => {
    const after = DEDUCTIONS.map((d) =>
      d.id === "db1446cf" ? { ...d, ride_bank_transaction_id: "0435d532" } : d
    );
    const loser = buildRideSuggestion({
      charge: CHARGES.find((c) => c.id === "2bd859a7"),
      deductions: after,
      charges: CHARGES,
    });
    expect(loser.kind).toBe("none");
    expect(loser.linkedElsewhere.map((d) => d.id)).toContain("db1446cf");
  });

  // WHY ExpenseCoding withholds the panel until BOTH reads have landed
  // (`rideSuggestionReady`). This documents the hazard the guard exists for: the
  // reverse half of the test is computed from the charge pool, so with an empty
  // pool a contested deduction looks like a clean single match.
  it("would mis-report a contested deduction as a clean match if the charge pool were empty", () => {
    const charge = CHARGES.find((c) => c.id === "0435d532");
    const withPool = buildRideSuggestion({ charge, deductions: DEDUCTIONS, charges: CHARGES });
    const withoutPool = buildRideSuggestion({ charge, deductions: DEDUCTIONS, charges: [] });
    expect(withPool.kind).toBe("contested");
    expect(withoutPool.kind).toBe("one");
    // Hence: never render the panel from a half-loaded pool.
  });

  it("offers a pick-list, not a guess, when several deductions match one charge", () => {
    const charge = chg("multi", "2026-10-20", 40, "pending_coding");
    const deductions = [
      ded("m1", "w1", "2026-10-17", "2026-10-30", -40, true, R),
      ded("m2", "w2", "2026-10-17", "2026-10-30", -40, true, R),
    ];
    const s = buildRideSuggestion({ charge, deductions, charges: [charge] });
    expect(s.kind).toBe("many");
    expect(s.candidates).toHaveLength(2);
  });
});

describe("the date window", () => {
  it("accepts 21 days before the period opens and 10 after it closes", () => {
    expect(chargeDateInWindow("2026-09-28", "2026-10-19", "2026-11-01")).toBe(true); // -21
    expect(chargeDateInWindow("2026-11-11", "2026-10-19", "2026-11-01")).toBe(true); // +10
    expect(RIDE_WINDOW_DAYS_BEFORE).toBe(21);
    expect(RIDE_WINDOW_DAYS_AFTER).toBe(10);
  });

  it("refuses a day outside it on either side", () => {
    expect(chargeDateInWindow("2026-09-27", "2026-10-19", "2026-11-01")).toBe(false); // -22
    expect(chargeDateInWindow("2026-11-12", "2026-10-19", "2026-11-01")).toBe(false); // +11
  });

  it("treats dates as calendar days, not local time", () => {
    // Would drift by one day if parsed in a timezone behind UTC.
    expect(chargeDateInWindow("2026-01-01", "2026-01-01", "2026-01-14")).toBe(true);
    expect(chargeDateInWindow("2026-01-25", "2026-01-01", "2026-01-14")).toBe(false);
  });

  it("refuses a missing or unparseable date rather than matching everything", () => {
    expect(chargeDateInWindow(null, "2026-10-19", "2026-11-01")).toBe(false);
    expect(chargeDateInWindow("2026-10-20", null, "2026-11-01")).toBe(false);
    expect(chargeDateInWindow("not-a-date", "2026-10-19", "2026-11-01")).toBe(false);
  });
});

describe("amounts match to the cent", () => {
  const period = ["2026-10-17", "2026-10-30"];
  const charge = chg("c", "2026-10-20", 20.92, "pending_coding");

  it("pairs an exact amount regardless of the deduction's sign", () => {
    const d = ded("d", "w", ...period, -20.92, true, R);
    expect(findRideDeductionsForCharge([d], charge).linkable).toHaveLength(1);
  });

  it("refuses a cent out", () => {
    for (const amount of [-20.91, -20.93, -2.09, -209.2]) {
      const d = ded("d", "w", ...period, amount, true, R);
      expect(findRideDeductionsForCharge([d], charge).linkable).toHaveLength(0);
    }
  });

  it("refuses a zero amount on either side", () => {
    expect(findRideDeductionsForCharge([ded("d", "w", ...period, 0, true, R)], charge).linkable).toHaveLength(0);
    expect(
      findRideDeductionsForCharge([ded("d", "w", ...period, -20.92, true, R)], { ...charge, amount: 0 }).linkable
    ).toHaveLength(0);
  });
});

describe("an unapplied deduction is reported, not offered", () => {
  const charge = CHARGES.find((c) => c.id === "4cbbf01a"); // $52.95, 2026-09-15

  it("puts Shanice Bryan's unapplied $52.95 under waiting rather than linkable", () => {
    const s = buildRideSuggestion({ charge, deductions: DEDUCTIONS, charges: CHARGES });
    expect(s.kind).toBe("none");
    expect(s.candidates).toHaveLength(0);
    expect(s.waiting.map((d) => d.id)).toEqual(["fac53a1c"]);
  });

  it("offers it once it is applied", () => {
    const after = DEDUCTIONS.map((d) => (d.id === "fac53a1c" ? { ...d, applied: true } : d));
    const s = buildRideSuggestion({ charge, deductions: after, charges: CHARGES });
    expect(s.kind).toBe("one");
    expect(s.deduction.id).toBe("fac53a1c");
  });

  it("but the reverse direction shows it immediately, because it writes nothing", () => {
    const unapplied = DEDUCTIONS.find((d) => d.id === "fac53a1c");
    const found = findRideChargesForDeduction(CHARGES, unapplied);
    expect(found.map(({ charge: c }) => c.id)).toContain("4cbbf01a");
  });
});

describe("the reverse direction", () => {
  const deduction = DEDUCTIONS.find((d) => d.id === "0eb04847");

  it("finds the charge for a deduction and reports its current coding", () => {
    const found = findRideChargesForDeduction(CHARGES, deduction, () => TRANSPORTATION_CODE);
    expect(found).toHaveLength(1);
    expect(found[0].charge.id).toBe(PROOF_CHARGE_ID);
    expect(found[0].currentCode).toBe(TRANSPORTATION_CODE);
    expect(found[0].alreadyAdvance).toBe(false);
  });

  it("marks a charge already on 150 as needing nothing", () => {
    const found = findRideChargesForDeduction(CHARGES, deduction, () => WORKER_ADVANCE_CODE);
    expect(found[0].alreadyAdvance).toBe(true);
  });

  it("returns nothing for a deduction that is already linked", () => {
    expect(
      findRideChargesForDeduction(CHARGES, { ...deduction, ride_bank_transaction_id: "x" })
    ).toHaveLength(0);
  });

  it("returns nothing for a written-off deduction", () => {
    const writtenOff = DEDUCTIONS.find((d) => d.id === "2e7f213b");
    expect(findRideChargesForDeduction(CHARGES, writtenOff)).toHaveLength(0);
  });
});

describe("near-identical worker names are flagged", () => {
  const JR = { id: "jr", first_name: "Donovan", last_name: "Williams Jr", status: "active" };
  const SR = { id: "sr", first_name: "Donnovan", last_name: "Williams Sr", status: "active" };
  const OTHER = { id: "ot", first_name: "Torika", last_name: "Cowa", status: "active" };

  it("flags the real Williams pair, in both directions", () => {
    expect(workerNameAmbiguity([JR, SR, OTHER], "jr").ambiguous).toBe(true);
    expect(workerNameAmbiguity([JR, SR, OTHER], "sr").ambiguous).toBe(true);
    expect(workerNameAmbiguity([JR, SR, OTHER], "sr").others[0].id).toBe("jr");
  });

  it("works because the suffix is stripped BEFORE comparing", () => {
    // With the suffix kept, these are two edits apart and would slip through.
    expect(workerNameKey(JR)).toBe("donovan williams");
    expect(workerNameKey(SR)).toBe("donnovan williams");
  });

  it("flags an identical name with only a different suffix", () => {
    const a = { id: "a", full_name: "John Smith Jr", status: "active" };
    const b = { id: "b", full_name: "John Smith Sr", status: "active" };
    expect(workerNameAmbiguity([a, b], "a").ambiguous).toBe(true);
  });

  it("does not flag a name that stands on its own", () => {
    expect(workerNameAmbiguity([JR, SR, OTHER], "ot").ambiguous).toBe(false);
  });

  it("ignores inactive workers — they cannot be picked", () => {
    expect(workerNameAmbiguity([JR, { ...SR, status: "inactive" }], "jr").ambiguous).toBe(false);
  });

  it("is quiet about an unknown worker instead of throwing", () => {
    expect(workerNameAmbiguity([JR], "nobody")).toEqual({ ambiguous: false, others: [] });
  });
});

describe("category helpers", () => {
  const CATEGORIES = [
    { id: "cat-150", code: "150", name: "Worker Advances (Repayable)" },
    { id: "cat-240", code: "240", name: "Transportation" },
  ];

  it("resolves the two codes this feature writes, from TEXT codes", () => {
    expect(categoryIdByCode(CATEGORIES, WORKER_ADVANCE_CODE)).toBe("cat-150");
    expect(categoryIdByCode(CATEGORIES, TRANSPORTATION_CODE)).toBe("cat-240");
  });

  it("returns an empty id rather than undefined when a code is missing", () => {
    expect(categoryIdByCode(CATEGORIES, 999)).toBe("");
    expect(categoryIdByCode([], 150)).toBe("");
  });

  it("reads the code off an allocation", () => {
    expect(allocationCategoryCode(CATEGORIES, { expense_category_id: "cat-150" })).toBe(150);
    expect(allocationCategoryCode(CATEGORIES, { expense_category_id: "nope" })).toBe(null);
  });

  it("states the codes the UI and the migration both name", () => {
    expect(WORKER_ADVANCE_CODE).toBe(150);
    expect(TRANSPORTATION_CODE).toBe(240);
    expect(NO_DEDUCTION_NOTE).toBe("no deduction found yet");
  });
});

describe("link bookkeeping", () => {
  it("treats a deduction with a charge id as linked", () => {
    expect(rideDeductionIsLinked({ ride_bank_transaction_id: "x" })).toBe(true);
    expect(rideDeductionIsLinked({ ride_bank_transaction_id: null })).toBe(false);
    expect(rideDeductionIsLinked({})).toBe(false);
  });

  it("finds the deduction linked to a given charge", () => {
    const rows = [{ id: "d", ride_bank_transaction_id: "c1" }];
    expect(linkedRideDeduction(rows, { id: "c1" }).id).toBe("d");
    expect(linkedRideDeduction(rows, { id: "c2" })).toBe(null);
  });
});

describe("where a charge links to", () => {
  const charge = { id: "c1", transaction_date: "2026-10-27" };

  it("sends an already-coded charge to the coded list, anchored on the row", () => {
    const url = rideChargeLink(charge, TRANSPORTATION_CODE);
    expect(url).toBe("/coded-transactions?month=2026-10&highlight=c1");
    expect(rideChargeLinkLabel(TRANSPORTATION_CODE)).toBe("Open");
  });

  it("sends an uncoded charge to the queue, and says so rather than promising a row", () => {
    expect(rideChargeLink(charge, null)).toBe("/expense-coding");
    expect(rideChargeLinkLabel(null)).toBe("Go to coding queue");
  });
});

describe("the migration and the matcher state the same rule", () => {
  const sql = readFileSync(
    path.join(process.cwd(), "supabase/migrations/20261123193813_ride_advance_link.sql"),
    "utf8"
  );

  it("uses the same window, both sides", () => {
    expect(sql).toContain(`interval '${RIDE_WINDOW_DAYS_BEFORE} day'`);
    expect(sql).toContain(`interval '${RIDE_WINDOW_DAYS_AFTER} day'`);
  });

  it("excludes written-off deductions and Direct Pay memos the same way", () => {
    expect(sql).toMatch(/description\s*!~\*\s*'written off'/);
    expect(sql).toMatch(/description\s*!~\*\s*'direct pay'/);
    expect(sql).toMatch(/description\s*~\*\s*'\(lyft\|uber\)'/);
  });

  it("requires the deduction to be applied and unlinked", () => {
    expect(sql).toMatch(/applied\s*=\s*true/);
    expect(sql).toMatch(/ride_bank_transaction_id is null/);
  });

  it("refuses to write unless it derives the reviewed 15 and $377.12", () => {
    expect(sql).toMatch(/v_rows\s*<>\s*15/);
    expect(sql).toMatch(/v_total\s*<>\s*377\.12/);
    expect(sql).toContain("raise exception");
  });

  it("guarantees one charge per deduction in the database, not just the UI", () => {
    expect(sql).toMatch(/create unique index[\s\S]*ride_bank_transaction_id/i);
    expect(sql).toMatch(/where ride_bank_transaction_id is not null/i);
  });

  it("leaves the uncoded proof charge unlinked by backfilling coded charges only", () => {
    expect(sql).toMatch(/t\.status\s*=\s*'coded'/);
  });

  it("creates no payment, payout or intercompany row", () => {
    // Comments are stripped first: the header SAYS "no intercompany transfer is
    // created", and prose must not be read as a statement either way.
    const code = sql.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).not.toMatch(/intercompany/i);
    expect(code).not.toMatch(/contractor_payment|check_register/i);
    // The only table it writes is the adjustment itself, and only that column.
    const writes = code.match(/\b(insert\s+into|update)\s+(public\.)?(\w+)/gi) || [];
    expect(writes.map((w) => w.split(/\s+/).pop().replace("public.", ""))).toEqual([
      "staff_payroll_adjustment",
    ]);
    expect(code).toMatch(/set ride_bank_transaction_id = u\.chg_id/);
  });

  it("adds the column as nullable, so every non-ride adjustment is unaffected", () => {
    const code = sql.replace(/--[^\n]*/g, "");
    expect(code).toMatch(/add column if not exists ride_bank_transaction_id uuid/i);
    expect(code).not.toMatch(/ride_bank_transaction_id uuid[^;]*not null/i);
    // Deleting a bank transaction must not delete payroll history.
    expect(code).toMatch(/on delete set null/i);
  });
});
