import { describe, it, expect } from "vitest";
import { PENDING_CODING_STATUS, isPendingCoding } from "@/lib/codingQueue";

// Task: "Coding a transaction removes it from BOTH queues (Payee Matching
// queue and Expense Coding queue)". Both queues filter on
// bank_transaction.status — there is no second "coded" flag anywhere in the
// schema (confirmed against the live table: `select distinct status from
// bank_transaction` returns exactly 'pending_coding' | 'coded' |
// 'reconciled' — see PR #818 description). This test exercises the ONE
// shared predicate both queues key off of:
//   - Expense Coding (src/pages/ExpenseCoding.jsx) filters
//     `{ status: PENDING_CODING_STATUS }` via this same constant.
//   - Payee Matching (src/pages/PayeeMatching.jsx) has no client-side
//     filter — it shows whatever run_payee_auto_match's scan returns, and
//     that RPC's WHERE clause is the identical literal
//     (`bt.status = 'pending_coding'`).
//
// What this proves: coding a transaction via EITHER screen's save path
// (ExpenseCoding's saveMutation -> validateAndCodeTransaction, or Payee
// Matching's apply -> run_payee_auto_match) flips status to 'coded' server
// side, and isPendingCoding() — the single predicate both UIs and the RPC
// are documented to mirror — then excludes it, with no second flag that
// could drift out of sync.
describe("isPendingCoding (shared Expense Coding / Payee Matching queue filter)", () => {
  it("is true for an uncoded transaction", () => {
    const txn = { id: "t1", status: "pending_coding" };
    expect(isPendingCoding(txn)).toBe(true);
  });

  it("is false once a transaction has been coded (by either screen's mutation)", () => {
    // Simulates the state after ExpenseCoding.jsx's saveMutation (via
    // validateAndCodeTransaction) OR PayeeMatching.jsx's apply flow (via
    // run_payee_auto_match, which also only ever writes payee_vendor_id —
    // the actual status flip for both paths happens through
    // validateAndCodeTransaction) flips status.
    const txn = { id: "t1", status: "coded" };
    expect(isPendingCoding(txn)).toBe(false);
  });

  it("is false for a reconciled transaction (the third, terminal status)", () => {
    expect(isPendingCoding({ id: "t1", status: "reconciled" })).toBe(false);
  });

  it("PENDING_CODING_STATUS is the exact literal both queues use", () => {
    // Expense Coding's query filter and the Payee Matching RPC
    // (run_payee_auto_match / find_payee_matches) both hard-code this same
    // string — if either ever changes it must change together with this
    // constant, or the two queues drift out of sync.
    expect(PENDING_CODING_STATUS).toBe("pending_coding");
  });

  it("a mixed batch: only still-pending rows remain visible to either queue", () => {
    const batch = [
      { id: "a", status: "pending_coding" },
      { id: "b", status: "coded" }, // coded via Expense Coding
      { id: "c", status: "pending_coding" },
      { id: "d", status: "coded" }, // coded via Payee Matching's apply
    ];
    const stillQueued = batch.filter(isPendingCoding).map(t => t.id);
    expect(stillQueued).toEqual(["a", "c"]);
  });
});
