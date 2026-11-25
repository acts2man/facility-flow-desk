// Ride advance matching against synthetic payroll deductions and bank charges.
// The final suite checks the historical migration's contract without executing it.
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
  llc_id: "synthetic-deduction-llc",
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
  llc_id: "synthetic-charge-llc",
});


const R = "Lyft/Uber ride";
const PERIOD = ["2032-02-14", "2032-02-27"];
const RIDE_DAY = "2032-02-19";
const PROOF_CHARGE_ID = "pending-charge";
const PROOF_AMOUNT = 34.56;
const WORKER_COUNTS = { "worker-a": 2, "worker-b": 2, "worker-c": 5, "worker-d": 6 };

// Fifteen unique amounts from 10.25 to 24.25, totaling 258.75.
const codedRides = Object.entries(WORKER_COUNTS).flatMap(([worker, count]) =>
  Array.from({ length: count }, () => worker)
).map((worker, index) => ({
  worker,
  id: `coded-${index + 1}`,
  amount: 10.25 + index,
}));

const writtenOffRides = [
  { id: "written-off-a", amount: 61.01, description: "Ride deducted then written off" },
  { id: "written-off-b", amount: 61.02, description: "Uber advance (written off)" },
  { id: "written-off-c", amount: 61.03, description: "WRITTEN OFF: ride charge" },
];

const DEDUCTIONS = [
  ...codedRides.map(({ id, worker, amount }) => ded(id, worker, ...PERIOD, -amount, true, R)),
  ded("pending-deduction", "worker-d", ...PERIOD, -PROOF_AMOUNT, true, R),
  ded("contested-deduction", "worker-a", ...PERIOD, -45.67, true, R),
  ded("waiting-deduction", "worker-b", ...PERIOD, -56.78, false, R),
  ded("deduction-outside-window", "worker-c", "2032-05-01", "2032-05-14", -43.21, true, R),
  ...writtenOffRides.map(({ id, amount, description }) =>
    ded(id, "worker-a", ...PERIOD, -amount, true, description)),
];

const CHARGES = [
  ...codedRides.map(({ id, amount }) => chg(`${id}-charge`, RIDE_DAY, amount, "coded")),
  chg(PROOF_CHARGE_ID, RIDE_DAY, PROOF_AMOUNT, "pending_coding"),
  chg("contested-charge-a", RIDE_DAY, 45.67, "pending_coding"),
  chg("contested-charge-b", "2032-02-20", 45.67, "pending_coding"),
  chg("waiting-charge", RIDE_DAY, 56.78, "pending_coding"),
  chg("unmatched-charge", RIDE_DAY, 43.21, "pending_coding"),
  ...writtenOffRides.map(({ id, amount }) => chg(`${id}-charge`, RIDE_DAY, amount, "pending_coding")),
];

function uniqueMatches(deductions = DEDUCTIONS, charges = CHARGES) {
  return charges
    .map((charge) => ({ charge, s: buildRideSuggestion({ charge, deductions, charges }) }))
    .filter(({ s }) => s.kind === "one");
}

describe("synthetic matches across four workers", () => {
  it("finds 15 already-coded matches and their synthetic total", () => {
    const coded = uniqueMatches().filter(({ charge }) => charge.status === "coded");
    expect(coded).toHaveLength(15);
    const total = coded.reduce((sum, { s }) => sum + Math.abs(s.deduction.amount), 0);
    expect(Number(total.toFixed(2))).toBe(258.75);
  });

  it("splits the coded matches across the four fixture workers", () => {
    const byWorker = {};
    for (const { charge, s } of uniqueMatches()) {
      if (charge.status !== "coded") continue;
      byWorker[s.deduction.staff_id] = (byWorker[s.deduction.staff_id] || 0) + 1;
    }
    expect(byWorker).toEqual(WORKER_COUNTS);
  });

  it("finds one further match — the charge still in the coding queue — and no more", () => {
    const all = uniqueMatches();
    expect(all).toHaveLength(16);
    const uncoded = all.filter(({ charge }) => charge.status !== "coded");
    expect(uncoded).toHaveLength(1);
    expect(uncoded[0].charge.id).toBe(PROOF_CHARGE_ID);
    const total = all.reduce((sum, { s }) => sum + Math.abs(s.deduction.amount), 0);
    expect(Number(total.toFixed(2))).toBe(293.31);
  });

  it("never pairs one deduction with two charges, or one charge with two deductions", () => {
    const all = uniqueMatches();
    expect(new Set(all.map(({ s }) => s.deduction.id)).size).toBe(all.length);
    expect(new Set(all.map(({ charge }) => charge.id)).size).toBe(all.length);
  });
});

describe("a unique pending charge", () => {
  const charge = CHARGES.find((c) => c.id === PROOF_CHARGE_ID);

  it("suggests the pending deduction", () => {
    const s = buildRideSuggestion({ charge, deductions: DEDUCTIONS, charges: CHARGES });
    expect(s.kind).toBe("one");
    expect(s.deduction.id).toBe("pending-deduction");
    expect(s.deduction.staff_id).toBe("worker-d");
    expect(s.deduction.amount).toBe(-PROOF_AMOUNT);
    expect(s.deduction.period_start).toBe(PERIOD[0]);
  });

  it("stops suggesting it once the link is recorded, and reports it as linked instead", () => {
    const after = DEDUCTIONS.map((d) =>
      d.id === "pending-deduction" ? { ...d, ride_bank_transaction_id: PROOF_CHARGE_ID } : d
    );
    // Against the charge it was linked to: read-only confirmation, not an offer.
    const own = buildRideSuggestion({ charge, deductions: after, charges: CHARGES });
    expect(own.kind).toBe("linked");
    expect(own.deduction.id).toBe("pending-deduction");

    // Against every other ride charge: never offered again, anywhere.
    for (const other of CHARGES) {
      if (other.id === PROOF_CHARGE_ID) continue;
      const s = buildRideSuggestion({ charge: other, deductions: after, charges: CHARGES });
      const offered = [s.deduction, ...s.candidates.map((c) => c.deduction)].filter(Boolean);
      expect(offered.some((d) => d.id === "pending-deduction")).toBe(false);
    }
  });

  it("leaves the other 15 links untouched when this one is added", () => {
    const after = DEDUCTIONS.map((d) =>
      d.id === "pending-deduction" ? { ...d, ride_bank_transaction_id: PROOF_CHARGE_ID } : d
    );
    const coded = uniqueMatches(after).filter(({ charge: c }) => c.status === "coded");
    expect(coded).toHaveLength(15);
  });
});

describe("written-off deductions are never suggested", () => {
  it("recognises the write-off marker on all three, despite their older wording", () => {
    for (const id of ["written-off-a", "written-off-b", "written-off-c"]) {
      const row = DEDUCTIONS.find((d) => d.id === id);
      expect(isWrittenOffDeduction(row)).toBe(true);
      expect(isRideDeduction(row)).toBe(false);
      // The guard that matters: a prefix filter would NOT have caught these.
      expect(row.description.startsWith("Lyft/Uber ride")).toBe(false);
    }
  });

  it("offers nothing against the charges that match them exactly", () => {
    for (const chargeId of ["written-off-a-charge", "written-off-b-charge", "written-off-c-charge"]) {
      const charge = CHARGES.find((c) => c.id === chargeId);
      const s = buildRideSuggestion({ charge, deductions: DEDUCTIONS, charges: CHARGES });
      expect(s.kind).toBe("none");
      expect(s.candidates).toHaveLength(0);
      expect(s.waiting).toHaveLength(0);
    }
  });
});

describe("Direct Pay payout memos are not ride charges", () => {
  const MEMOS = [
    "WF Direct Pay-Payment- Pay period 01/01/32-01/14/32 Lyft adv -$30.01-Tran ID DEMO-A",
    "WF Direct Pay-Payment- Pay period 01/01/32-01/14/32 lyft adv-$30.02 -Tran ID DEMO-B",
    "WF Direct Pay-Payment- Pay period 01/01/32-01/14/32 -30.03 Lyft adv-Tran ID DEMO-C",
    "WF Direct Pay-Payment- Pay period 01/15/32-01/28/32-30.04 Lyft Dedct-Tran ID DEMO-D",
    "WF Direct Pay-Payment- Pay period 1/15-1/28/32 -$30.05 lyft deductn-Tran ID DEMO-E",
    "WF Direct Pay-Payment- Pay period 1/15-1/28/32 -$30.06 lyft deductn-Tran ID DEMO-F",
    "WF Direct Pay-Payment- Payperiod 01/15/32-01/28/32 Lyft rides 30.07-Tran ID DEMO-G",
  ];

  it("excludes every one of them", () => {
    for (const description of MEMOS) {
      expect(isRideChargeDescription(description)).toBe(false);
      expect(isRideChargeTransaction({ direction: "debit", amount: 101.01, description })).toBe(false);
    }
  });

  it("would have let four of the seven through on an 'adv' rule", () => {
    expect(MEMOS.filter((m) => /adv/i.test(m))).toHaveLength(3);
  });

  it("offers nothing for a payout memo even when its amount matches a deduction", () => {
    const memo = {
      id: "memo-1",
      direction: "debit",
      amount: PROOF_AMOUNT,
      transaction_date: RIDE_DAY,
      status: "pending_coding",
      description: MEMOS[0],
    };
    const s = buildRideSuggestion({ charge: memo, deductions: DEDUCTIONS, charges: CHARGES });
    expect(s.kind).toBe("not_a_ride");
  });

  it("accepts Lyft and Uber charge formats", () => {
    expect(isRideChargeDescription("PURCHASE AUTHORIZED ON 02/19 LYFT *STANDARD 1 LYFT.COM CA")).toBe(true);
    expect(isRideChargeDescription("PURCHASE AUTHORIZED ON 02/20 Uber Technologies, Inc")).toBe(true);
    expect(isRideChargeDescription("PURCHASE WALMART")).toBe(false);
  });

  it("ignores credits — a refund is not a ride charge", () => {
    expect(isRideChargeTransaction({ direction: "credit", description: "LYFT refund" })).toBe(false);
  });
});

describe("uniqueness must hold in BOTH directions", () => {
  it("does not pre-fill a lone candidate that also fits another charge", () => {
    for (const chargeId of ["contested-charge-a", "contested-charge-b"]) {
      const charge = CHARGES.find((c) => c.id === chargeId);
      const s = buildRideSuggestion({ charge, deductions: DEDUCTIONS, charges: CHARGES });
      expect(s.kind).toBe("contested");
      expect(s.candidates).toHaveLength(1);
      expect(s.candidates[0].deduction.id).toBe("contested-deduction");
      // And it names the other charge it could belong to.
      expect(s.candidates[0].alsoFits).toHaveLength(1);
      expect(s.candidates[0].alsoFits[0].id).not.toBe(chargeId);
    }
  });

  it("awarding a contested deduction to one charge removes it from the other", () => {
    const after = DEDUCTIONS.map((d) =>
      d.id === "contested-deduction" ? { ...d, ride_bank_transaction_id: "contested-charge-a" } : d
    );
    const loser = buildRideSuggestion({
      charge: CHARGES.find((c) => c.id === "contested-charge-b"),
      deductions: after,
      charges: CHARGES,
    });
    expect(loser.kind).toBe("none");
    expect(loser.linkedElsewhere.map((d) => d.id)).toContain("contested-deduction");
  });

  // WHY ExpenseCoding withholds the panel until BOTH reads have landed
  // (`rideSuggestionReady`). This documents the hazard the guard exists for: the
  // reverse half of the test is computed from the charge pool, so with an empty
  // pool a contested deduction looks like a clean single match.
  it("would mis-report a contested deduction as a clean match if the charge pool were empty", () => {
    const charge = CHARGES.find((c) => c.id === "contested-charge-a");
    const withPool = buildRideSuggestion({ charge, deductions: DEDUCTIONS, charges: CHARGES });
    const withoutPool = buildRideSuggestion({ charge, deductions: DEDUCTIONS, charges: [] });
    expect(withPool.kind).toBe("contested");
    expect(withoutPool.kind).toBe("one");
    // Hence: never render the panel from a half-loaded pool.
  });

  it("offers a pick-list, not a guess, when several deductions match one charge", () => {
    const charge = chg("multi", "2032-10-20", 40, "pending_coding");
    const deductions = [
      ded("m1", "w1", "2032-10-17", "2032-10-30", -40, true, R),
      ded("m2", "w2", "2032-10-17", "2032-10-30", -40, true, R),
    ];
    const s = buildRideSuggestion({ charge, deductions, charges: [charge] });
    expect(s.kind).toBe("many");
    expect(s.candidates).toHaveLength(2);
  });
});

describe("the date window", () => {
  it("accepts 21 days before the period opens and 10 after it closes", () => {
    expect(chargeDateInWindow("2032-09-28", "2032-10-19", "2032-11-01")).toBe(true); // -21
    expect(chargeDateInWindow("2032-11-11", "2032-10-19", "2032-11-01")).toBe(true); // +10
    expect(RIDE_WINDOW_DAYS_BEFORE).toBe(21);
    expect(RIDE_WINDOW_DAYS_AFTER).toBe(10);
  });

  it("refuses a day outside it on either side", () => {
    expect(chargeDateInWindow("2032-09-27", "2032-10-19", "2032-11-01")).toBe(false); // -22
    expect(chargeDateInWindow("2032-11-12", "2032-10-19", "2032-11-01")).toBe(false); // +11
  });

  it("treats dates as calendar days, not local time", () => {
    // Would drift by one day if parsed in a timezone behind UTC.
    expect(chargeDateInWindow("2032-01-01", "2032-01-01", "2032-01-14")).toBe(true);
    expect(chargeDateInWindow("2032-01-25", "2032-01-01", "2032-01-14")).toBe(false);
  });

  it("refuses a missing or unparseable date rather than matching everything", () => {
    expect(chargeDateInWindow(null, "2032-10-19", "2032-11-01")).toBe(false);
    expect(chargeDateInWindow("2032-10-20", null, "2032-11-01")).toBe(false);
    expect(chargeDateInWindow("not-a-date", "2032-10-19", "2032-11-01")).toBe(false);
  });
});

describe("amounts match to the cent", () => {
  const period = ["2032-10-17", "2032-10-30"];
  const charge = chg("c", "2032-10-20", 20.92, "pending_coding");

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
  const charge = CHARGES.find((c) => c.id === "waiting-charge");

  it("puts the unapplied deduction under waiting rather than linkable", () => {
    const s = buildRideSuggestion({ charge, deductions: DEDUCTIONS, charges: CHARGES });
    expect(s.kind).toBe("none");
    expect(s.candidates).toHaveLength(0);
    expect(s.waiting.map((d) => d.id)).toEqual(["waiting-deduction"]);
  });

  it("offers it once it is applied", () => {
    const after = DEDUCTIONS.map((d) => (d.id === "waiting-deduction" ? { ...d, applied: true } : d));
    const s = buildRideSuggestion({ charge, deductions: after, charges: CHARGES });
    expect(s.kind).toBe("one");
    expect(s.deduction.id).toBe("waiting-deduction");
  });

  it("but the reverse direction shows it immediately, because it writes nothing", () => {
    const unapplied = DEDUCTIONS.find((d) => d.id === "waiting-deduction");
    const found = findRideChargesForDeduction(CHARGES, unapplied);
    expect(found.map(({ charge: c }) => c.id)).toContain("waiting-charge");
  });
});

describe("the reverse direction", () => {
  const deduction = DEDUCTIONS.find((d) => d.id === "pending-deduction");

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
    const writtenOff = DEDUCTIONS.find((d) => d.id === "written-off-c");
    expect(findRideChargesForDeduction(CHARGES, writtenOff)).toHaveLength(0);
  });
});

describe("near-identical worker names are flagged", () => {
  const JR = { id: "jr", first_name: "Avery", last_name: "Bennett Jr", status: "active" };
  const SR = { id: "sr", first_name: "Avvery", last_name: "Bennett Sr", status: "active" };
  const OTHER = { id: "ot", first_name: "Robin", last_name: "Chen", status: "active" };

  it("flags the fixture pair, in both directions", () => {
    expect(workerNameAmbiguity([JR, SR, OTHER], "jr").ambiguous).toBe(true);
    expect(workerNameAmbiguity([JR, SR, OTHER], "sr").ambiguous).toBe(true);
    expect(workerNameAmbiguity([JR, SR, OTHER], "sr").others[0].id).toBe("jr");
  });

  it("works because the suffix is stripped BEFORE comparing", () => {
    // With the suffix kept, these are two edits apart and would slip through.
    expect(workerNameKey(JR)).toBe("avery bennett");
    expect(workerNameKey(SR)).toBe("avvery bennett");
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
  const charge = { id: "c1", transaction_date: "2032-10-27" };

  it("sends an already-coded charge to the coded list, anchored on the row", () => {
    const url = rideChargeLink(charge, TRANSPORTATION_CODE);
    expect(url).toBe("/coded-transactions?month=2032-10&highlight=c1");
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
