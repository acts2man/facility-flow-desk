import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import {
  allocationHomeId,
  buildHomePortionIndex,
  homePortionOfTransaction,
  homesForTransaction,
  indexAllocationsByTransaction,
  transactionBelongsToHome,
} from "../transactionHomeScope";

// ── Fixture: the shape production actually has ────────────────────────────────
// bank_transaction.facility_id is NULL on every row (verified: 0 of 6,676 rows
// carry one). transaction_allocation.facility_id is populated on every row
// (7,200 of 7,200). A census split writes one allocation PER HOME off ONE bank
// row, which is exactly why the transaction cannot carry a single home id.
const HOME_19 = "f2f884b9-b5cd-47d3-aa70-04e5ab50284f"; // #19 Villa Natomas
const HOME_20 = "home-20";
const HOME_21 = "home-21";
const HOME_22 = "home-22";

const tx = (id, extra = {}) => ({
  id,
  facility_id: null, // ← the whole point: never populated
  llc_id: "LLC-0011",
  status: "coded",
  ...extra,
});

describe("membership — resolving the home through transaction_allocation", () => {
  const censusSplit = tx("tx-check", { amount: -300000 });
  const splitAllocs = [
    { bank_transaction_id: "tx-check", facility_id: HOME_19, amount: 75000 },
    { bank_transaction_id: "tx-check", facility_id: HOME_20, amount: 75000 },
    { bank_transaction_id: "tx-check", facility_id: HOME_21, amount: 75000 },
    { bank_transaction_id: "tx-check", facility_id: HOME_22, amount: 75000 },
  ];

  it("matches a home the transaction was split across, even though facility_id is NULL", () => {
    // The old predicate — `t.facility_id === facilityFilter` — is what returned
    // zero rows for home 19 in production.
    expect(censusSplit.facility_id === HOME_19).toBe(false);
    expect(transactionBelongsToHome(censusSplit, splitAllocs, HOME_19)).toBe(true);
  });

  it("matches EVERY home in the split, not just the first", () => {
    [HOME_19, HOME_20, HOME_21, HOME_22].forEach((h) => {
      expect(transactionBelongsToHome(censusSplit, splitAllocs, h)).toBe(true);
    });
    expect(homesForTransaction(censusSplit, splitAllocs).size).toBe(4);
  });

  it("does not match a home with no allocation on the transaction", () => {
    expect(transactionBelongsToHome(censusSplit, splitAllocs, "home-99")).toBe(false);
  });

  it("falls back to the parent transaction's column only for legacy rows that carry one", () => {
    const legacy = tx("tx-legacy", { facility_id: HOME_19 });
    expect(allocationHomeId({ facility_id: null }, legacy)).toBe(HOME_19);
    expect(allocationHomeId({ facility_id: HOME_20 }, legacy)).toBe(HOME_20);
  });
});

describe("money — a home's figure is its allocation amount, never the whole transaction", () => {
  const CHECK_TOTAL = 300000;
  const censusSplit = tx("tx-check", { amount: -CHECK_TOTAL });
  const splitAllocs = [
    { bank_transaction_id: "tx-check", facility_id: HOME_19, amount: 120000 },
    { bank_transaction_id: "tx-check", facility_id: HOME_20, amount: 90000 },
    { bank_transaction_id: "tx-check", facility_id: HOME_21, amount: 60000 },
    { bank_transaction_id: "tx-check", facility_id: HOME_22, amount: 30000 },
  ];

  it("gives each home its own slice — a $300,000 check never reads as $300,000 four times", () => {
    const perHome = [HOME_19, HOME_20, HOME_21, HOME_22].map(
      (h) => homePortionOfTransaction(censusSplit, splitAllocs, h).amount
    );
    expect(perHome).toEqual([120000, 90000, 60000, 30000]);
    perHome.forEach((amt) => expect(amt).not.toBe(CHECK_TOTAL));
    // And the slices tie back out to the transaction.
    expect(perHome.reduce((a, b) => a + b, 0)).toBe(CHECK_TOTAL);
  });

  it("flags a split so a UI can show '$X of $Y' rather than implying the whole amount", () => {
    expect(homePortionOfTransaction(censusSplit, splitAllocs, HOME_19).isSplit).toBe(true);

    const single = tx("tx-single", { amount: -412.5 });
    const singleAllocs = [{ bank_transaction_id: "tx-single", facility_id: HOME_19, amount: 412.5 }];
    const portion = homePortionOfTransaction(single, singleAllocs, HOME_19);
    expect(portion).toEqual({ matched: true, amount: 412.5, isSplit: false });
  });

  it("sums several allocations against the SAME home into one portion", () => {
    // e.g. one check coded to two categories, both for home 19.
    const t = tx("tx-multi", { amount: -500 });
    const allocs = [
      { bank_transaction_id: "tx-multi", facility_id: HOME_19, amount: 300 },
      { bank_transaction_id: "tx-multi", facility_id: HOME_19, amount: 200 },
    ];
    const portion = homePortionOfTransaction(t, allocs, HOME_19);
    expect(portion.amount).toBe(500);
    expect(portion.isSplit).toBe(false);
  });
});

describe("buildHomePortionIndex — the filter and the figure in one pass", () => {
  const transactions = [
    tx("t-split", { amount: -1000 }),
    tx("t-home19-only", { amount: -250 }),
    tx("t-other-home", { amount: -999 }),
    tx("t-uncoded", { amount: -777, status: "pending_coding" }),
  ];
  const allocations = [
    { bank_transaction_id: "t-split", facility_id: HOME_19, amount: 400 },
    { bank_transaction_id: "t-split", facility_id: HOME_20, amount: 600 },
    { bank_transaction_id: "t-home19-only", facility_id: HOME_19, amount: 250 },
    { bank_transaction_id: "t-other-home", facility_id: HOME_20, amount: 999 },
    // t-uncoded has NO allocations — uncoded rows never do.
  ];
  const byTx = indexAllocationsByTransaction(allocations);

  it("returns null when no home is selected, so callers keep whole-transaction amounts", () => {
    expect(buildHomePortionIndex(transactions, byTx, "all")).toBeNull();
    expect(buildHomePortionIndex(transactions, byTx, null)).toBeNull();
  });

  it("keeps exactly the transactions that touch the home", () => {
    const idx = buildHomePortionIndex(transactions, byTx, HOME_19);
    expect([...idx.keys()].sort()).toEqual(["t-home19-only", "t-split"]);
    expect(idx.has("t-other-home")).toBe(false);
  });

  it("totals the home's portions, not the transactions' amounts", () => {
    const idx = buildHomePortionIndex(transactions, byTx, HOME_19);
    const total = [...idx.values()].reduce((s, v) => s + v.amount, 0);
    expect(total).toBe(650); // 400 + 250 — NOT 1000 + 250
  });

  it("drops uncoded transactions from every home, because they have no home yet", () => {
    const idx = buildHomePortionIndex(transactions, byTx, HOME_19);
    expect(idx.has("t-uncoded")).toBe(false);
    expect(buildHomePortionIndex(transactions, byTx, HOME_20).has("t-uncoded")).toBe(false);
  });

  it("ignores allocation rows with no parent transaction id", () => {
    const map = indexAllocationsByTransaction([{ facility_id: HOME_19, amount: 5 }, null]);
    expect(map.size).toBe(0);
  });
});

// ── Source guard ─────────────────────────────────────────────────────────────
// The bug this file exists to prevent is a one-line predicate, and it is easy to
// reintroduce by copy-paste. bank_transaction.facility_id is NULL on every row,
// so ANY filter comparing it to a selected home can only ever return nothing.
describe("no screen filters bank transactions on bank_transaction.facility_id", () => {
  const ROOTS = ["src/pages", "src/components"];

  function walk(dir, out = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "__tests__") walk(full, out);
      } else if (/\.jsx?$/.test(entry.name)) {
        out.push(full);
      }
    }
    return out;
  }

  // Only files that actually handle bank transactions. Other entities (compliance
  // tasks, timecards, shifts, invoices) DO carry a real facility_id and filtering
  // on it there is correct — this guard is about bank_transaction specifically.
  const files = ROOTS.flatMap((r) => walk(path.resolve(process.cwd(), r))).filter((f) =>
    /\bBankTransaction\b|\bbank_transaction\b/.test(fs.readFileSync(f, "utf8"))
  );

  it("scans the finance screens that handle bank transactions", () => {
    // Guard against the filter above silently matching nothing and the real
    // assertion below passing vacuously.
    expect(files.length).toBeGreaterThan(10);
    const rel = files.map((f) => path.relative(process.cwd(), f));
    expect(rel).toContain("src/pages/ExpenseCoding.jsx");
    expect(rel).toContain("src/pages/CodedTransactions.jsx");
  });

  it("finds no `<tx>.facility_id !== <someFacilityFilter>` predicate anywhere", () => {
    // Matches the exact shape of the original bug: a transaction-ish identifier's
    // .facility_id compared against a facility/home filter variable.
    const BAD = /\b(t|tx|txn|transaction|row|bt)\s*\??\.\s*facility_id\s*(!==|===|!=|==)\s*\w*[Ff]acilit\w*/;
    const offenders = files
      .map((f) => [f, fs.readFileSync(f, "utf8")])
      .flatMap(([f, src]) =>
        src
          .split("\n")
          .map((line, i) => [f, i + 1, line])
          .filter(([, , line]) => BAD.test(line) && !line.trim().startsWith("//"))
      )
      .map(([f, n, line]) => `${path.relative(process.cwd(), f)}:${n}: ${line.trim()}`);

    expect(offenders).toEqual([]);
  });

  it("keeps the Expense Coding queue free of any home filter (uncoded rows have no home)", () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), "src/pages/ExpenseCoding.jsx"), "utf8");
    // No facility filter state, and no facility-filter predicate.
    expect(/const \[facilityFilter/.test(src)).toBe(false);
    expect(/facilityFilter\s*!==\s*"all"/.test(src)).toBe(false);
  });
});
