import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock the Supabase-backed entity client the matcher reads through.
const filterMock = vi.fn();
vi.mock("@/api/base44Client", () => ({
  base44: { entities: { CheckRegister: { filter: (...a) => filterMock(...a) } } },
}));

import { findRegisterMatchesForTransaction, REGISTER_MATCH_WINDOW_DAYS } from "@/lib/checkClearingMatch";

// A bank CHECK debit that cleared 2026-07-20 for $250.00 under LLC-0001.
const TXN = {
  id: "bt-1",
  description: "CHECK 1234",
  llc_id: "LLC-0001",
  amount: 250,
  transaction_date: "2026-07-20",
};

const check = (over) => ({
  id: "c",
  status: "outstanding",
  matched_bank_transaction_id: null,
  llc_id: "LLC-0001",
  amount: 250,
  check_number: "1234",
  check_date: "2026-07-10",
  ...over,
});

beforeEach(() => filterMock.mockReset());

describe("findRegisterMatchesForTransaction", () => {
  it("returns [] when the description is not a CHECK (feature stays dormant)", async () => {
    const out = await findRegisterMatchesForTransaction({ ...TXN, description: "ACH PAYMENT" });
    expect(out).toEqual([]);
    expect(filterMock).not.toHaveBeenCalled();
  });

  it("returns [] when llc_id or transaction_date is missing", async () => {
    expect(await findRegisterMatchesForTransaction({ ...TXN, llc_id: null })).toEqual([]);
    expect(await findRegisterMatchesForTransaction({ ...TXN, transaction_date: null })).toEqual([]);
    expect(filterMock).not.toHaveBeenCalled();
  });

  it("scopes the register query to outstanding + unmatched + same llc", async () => {
    filterMock.mockResolvedValue([]);
    await findRegisterMatchesForTransaction(TXN);
    expect(filterMock).toHaveBeenCalledWith(
      { status: "outstanding", matched_bank_transaction_id: null, llc_id: "LLC-0001" },
      "-check_date",
      5000,
    );
  });

  it("keeps only exact-amount checks written 0..window days BEFORE the bank date", async () => {
    filterMock.mockResolvedValue([
      check({ id: "same-day", check_date: "2026-07-20" }),          // 0 days → keep
      check({ id: "in-window", check_date: "2026-07-05" }),         // 15 days → keep
      check({ id: "edge", check_date: `2026-06-05` }),              // 45 days → keep (inclusive)
      check({ id: "too-old", check_date: "2026-05-01" }),           // >45 days → drop
      check({ id: "after-bank", check_date: "2026-07-25" }),        // after bank date → drop
      check({ id: "wrong-amount", amount: 250.01 }),                // off by a cent → drop
    ]);
    const out = await findRegisterMatchesForTransaction(TXN);
    expect(out.map((c) => c.id)).toEqual(["same-day", "in-window", "edge"]);
  });

  it("sorts closest check_date to the bank date first", async () => {
    filterMock.mockResolvedValue([
      check({ id: "far", check_date: "2026-07-01" }),
      check({ id: "near", check_date: "2026-07-18" }),
      check({ id: "mid", check_date: "2026-07-10" }),
    ]);
    const out = await findRegisterMatchesForTransaction(TXN);
    expect(out.map((c) => c.id)).toEqual(["near", "mid", "far"]);
  });

  it("respects a custom window", async () => {
    filterMock.mockResolvedValue([check({ id: "d20", check_date: "2026-06-30" })]); // 20 days
    expect((await findRegisterMatchesForTransaction(TXN, { windowDays: 10 })).map((c) => c.id)).toEqual([]);
    expect((await findRegisterMatchesForTransaction(TXN, { windowDays: 25 })).map((c) => c.id)).toEqual(["d20"]);
  });

  it("returns [] when the register query yields nothing", async () => {
    // The module also guards the read with `.catch(() => [])`, so an empty result
    // and a swallowed read failure converge on the same empty-list contract.
    filterMock.mockResolvedValue([]);
    const out = await findRegisterMatchesForTransaction(TXN);
    expect(out).toEqual([]);
  });

  it("exposes a sane default window", () => {
    expect(REGISTER_MATCH_WINDOW_DAYS).toBe(45);
  });
});
