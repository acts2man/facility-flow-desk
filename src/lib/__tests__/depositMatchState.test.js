import { describe, it, expect } from "vitest";
import { buildLinkedDepositIds, isDepositMatched } from "@/lib/depositMatchState";
import { duplicateGroups } from "@/lib/bankReconciliation";

describe("buildLinkedDepositIds", () => {
  it("collects deposits linked by any of the three link tables", () => {
    const ids = buildLinkedDepositIds({
      matches: [{ bank_transaction_id: "m1" }],
      payments: [{ bank_transaction_id: "p1" }, { bank_transaction_id: null }],
      pni: [{ bank_transaction_id: "n1" }],
    });
    expect([...ids].sort()).toEqual(["m1", "n1", "p1"]);
  });

  it("ignores soft-voided payments and voided/deleted PNI rows", () => {
    const ids = buildLinkedDepositIds({
      payments: [{ bank_transaction_id: "p1", is_soft_deleted: true }],
      pni: [
        { bank_transaction_id: "n1", voided_at: "2026-09-01T00:00:00Z" },
        { bank_transaction_id: "n2", deleted_at: "2026-09-01T00:00:00Z" },
      ],
    });
    expect(ids.size).toBe(0);
  });
});

describe("isDepositMatched", () => {
  const linked = new Set(["linked"]);

  it("never reads the cached has_matched_payments flag", () => {
    // Flag TRUE but no link and not reconciled → open.
    expect(isDepositMatched({ id: "x", status: "pending_coding", has_matched_payments: true }, linked)).toBe(false);
    // Flag FALSE but a live link row exists (the drifted auto-match case) → matched.
    expect(isDepositMatched({ id: "linked", status: "pending_coding", has_matched_payments: false }, linked)).toBe(true);
  });

  it("treats status 'reconciled' as matched", () => {
    expect(isDepositMatched({ id: "y", status: "reconciled" }, linked)).toBe(true);
  });

  it("is open when links have not loaded", () => {
    expect(isDepositMatched({ id: "linked", status: "pending_coding" }, null)).toBe(false);
  });
});

describe("duplicateGroups matched state", () => {
  it("counts matched from the link set, not the flag", () => {
    const base = { bank_account_id: "a", transaction_date: "2026-07-17", amount: 5318.54, direction: "credit", description: "ACH", status: "pending_coding" };
    const txns = [
      { ...base, id: "1", has_matched_payments: false },
      { ...base, id: "2", has_matched_payments: true },
    ];
    const [g] = duplicateGroups(txns, new Set(["1"]));
    expect(g.matchedCount).toBe(1);
    expect(g.rows.find((r) => r.id === "1").is_matched).toBe(true);
    expect(g.rows.find((r) => r.id === "2").is_matched).toBe(false);
  });
});
