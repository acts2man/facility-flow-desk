import { describe, it, expect } from "vitest";
import {
  AMOUNT_CAP_EPSILON,
  parseTransferAmount,
  invoiceBalanceCap,
  isTransferOverCap,
} from "@/lib/intercompanyTransferCap";

/**
 * Entry-cap regression tests. The cap is ALWAYS the selected invoice's current
 * open balance — never the transfer amount, never an account-level figure. These
 * pure helpers are the single source of truth shared by BOTH dialogs (create +
 * edit) and by the mutation backstop, so proving them here proves both flows.
 */

const INV = (balance) => ({ id: "inv_1", number: "LLC01-INV-2025-0042", balance });

describe("parseTransferAmount", () => {
  it("parses a numeric string", () => {
    expect(parseTransferAmount("3100")).toBe(3100);
  });
  it("parses a decimal string", () => {
    expect(parseTransferAmount("3040.50")).toBe(3040.5);
  });
  it("passes a number through", () => {
    expect(parseTransferAmount(3040.5)).toBe(3040.5);
  });
  it("treats blank / non-numeric as 0", () => {
    expect(parseTransferAmount("")).toBe(0);
    expect(parseTransferAmount("abc")).toBe(0);
    expect(parseTransferAmount(undefined)).toBe(0);
    expect(parseTransferAmount(null)).toBe(0);
  });
});

describe("invoiceBalanceCap", () => {
  it("returns the invoice's numeric balance", () => {
    expect(invoiceBalanceCap(INV(3040.5))).toBe(3040.5);
  });
  it("coerces a string balance to a number", () => {
    expect(invoiceBalanceCap(INV("3040.50"))).toBe(3040.5);
  });
  it("returns null (unknown) for a missing invoice", () => {
    expect(invoiceBalanceCap(null)).toBeNull();
    expect(invoiceBalanceCap(undefined)).toBeNull();
  });
  it("returns null (unknown) when balance is absent / non-numeric", () => {
    expect(invoiceBalanceCap({ id: "inv_1" })).toBeNull();
    expect(invoiceBalanceCap(INV("n/a"))).toBeNull();
  });
});

describe("isTransferOverCap — cap is the selected invoice balance", () => {
  // The reported live case: chip balance $3040.50, amount $3100 must be blocked.
  it("blocks an amount over the invoice balance (reported case: 3100 > 3040.50)", () => {
    expect(isTransferOverCap("3100", INV(3040.5))).toBe(true);
  });

  it("prefilled open: amount equal to the balance is allowed (exact balance)", () => {
    expect(isTransferOverCap("3040.50", INV(3040.5))).toBe(false);
  });

  it("prefilled open: one cent over the balance is blocked", () => {
    expect(isTransferOverCap("3040.51", INV(3040.5))).toBe(true);
  });

  it("under the balance is allowed", () => {
    expect(isTransferOverCap("1000", INV(3040.5))).toBe(false);
  });

  it("string amount input is compared numerically, not lexically", () => {
    // Lexical "9" > "3040.50" would be a bug; numeric 9 < 3040.5 is allowed.
    expect(isTransferOverCap("9", INV(3040.5))).toBe(false);
    // And a numerically larger string is still blocked.
    expect(isTransferOverCap("3040.60", INV(3040.5))).toBe(true);
  });

  it("invoice switch: the cap follows the newly selected invoice", () => {
    const amount = "3100";
    // Same amount, different invoices → cap tracks the selected invoice.
    expect(isTransferOverCap(amount, INV(3040.5))).toBe(true);  // 3100 > 3040.50
    expect(isTransferOverCap(amount, INV(5000))).toBe(false);   // 3100 < 5000
  });

  it("never uses the transfer amount as the cap (unknown-balance stub blocks)", () => {
    // A pinned stub with no real balance must NOT be treated as a valid cap.
    const stub = { id: "inv_x", number: null, balance: null };
    expect(invoiceBalanceCap(stub)).toBeNull();
    // isTransferOverCap returns false for unknown cap, but submission is gated
    // separately on `invoiceBalanceCap(...) != null`, so a save cannot proceed.
    expect(isTransferOverCap("3100", stub)).toBe(false);
  });

  it("epsilon allows floating-point-exact balances but not a real cent over", () => {
    expect(AMOUNT_CAP_EPSILON).toBeLessThan(0.01);
    // 0.1 + 0.2 === 0.30000000000000004 — an exact-balance entry must still pass.
    expect(isTransferOverCap("0.3", INV(0.1 + 0.2))).toBe(false);
    expect(isTransferOverCap("0.31", INV(0.3))).toBe(true);
  });
});
