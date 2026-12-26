import { describe, it, expect } from "vitest";
import {
  AUTO_CODED_NOTE_PREFIX,
  DEFAULT_MATCH_TYPE,
  autoCodedRulePattern,
  autoCodedTransactionIds,
  describeApplyResult,
  findRuleForPattern,
  isAutoCodedAllocation,
  isDuplicateRuleError,
  normalizeApplyResult,
  normalizeRulePattern,
} from "@/lib/vendorRules";

describe("normalizeRulePattern", () => {
  it("btrims like the DB CHECK constraint expects", () => {
    expect(normalizeRulePattern("  COSTCO  ")).toBe("COSTCO");
    expect(normalizeRulePattern("\tPG&E\n")).toBe("PG&E");
  });

  it("is null/undefined safe", () => {
    expect(normalizeRulePattern(null)).toBe("");
    expect(normalizeRulePattern(undefined)).toBe("");
  });
});

describe("findRuleForPattern", () => {
  const rules = [
    { id: "r1", match_pattern: "COSTCO", match_type: "contains", active: true },
    { id: "r2", match_pattern: "  pg&e ", match_type: "contains", active: true },
    { id: "r3", match_pattern: "OLD PAYEE", match_type: "contains", active: false },
    { id: "r4", match_pattern: "SAFEWAY", match_type: "exact", active: true },
  ];

  it("matches on lower(btrim(pattern)) — the unique index's own key", () => {
    expect(findRuleForPattern(rules, "costco")?.id).toBe("r1");
    expect(findRuleForPattern(rules, "  PG&E  ")?.id).toBe("r2");
  });

  it("ignores inactive rules (uq_vendor_rule_pattern is partial: WHERE active)", () => {
    expect(findRuleForPattern(rules, "OLD PAYEE")).toBeNull();
  });

  it("matches across match_types when none is pinned", () => {
    expect(findRuleForPattern(rules, "SAFEWAY")?.id).toBe("r4");
  });

  it("respects a pinned match_type", () => {
    expect(findRuleForPattern(rules, "SAFEWAY", DEFAULT_MATCH_TYPE)).toBeNull();
    expect(findRuleForPattern(rules, "SAFEWAY", "exact")?.id).toBe("r4");
  });

  it("treats a missing match_type as the default", () => {
    const list = [{ id: "r9", match_pattern: "AMAZON", active: true }];
    expect(findRuleForPattern(list, "amazon", DEFAULT_MATCH_TYPE)?.id).toBe("r9");
  });

  it("never matches an empty pattern, and tolerates bad input", () => {
    expect(findRuleForPattern(rules, "   ")).toBeNull();
    expect(findRuleForPattern(null, "COSTCO")).toBeNull();
    expect(findRuleForPattern(undefined, "COSTCO")).toBeNull();
  });
});

describe("isDuplicateRuleError", () => {
  it("detects the PostgrestError shape (code 23505)", () => {
    expect(isDuplicateRuleError({ code: "23505", message: "duplicate key value" })).toBe(true);
  });

  it("detects the constraint by name when the error has been re-wrapped", () => {
    expect(
      isDuplicateRuleError(new Error('duplicate key value violates unique constraint "uq_vendor_rule_pattern"')),
    ).toBe(true);
  });

  it("does not fire on unrelated errors", () => {
    expect(isDuplicateRuleError(new Error("network error"))).toBe(false);
    expect(isDuplicateRuleError({ code: "23503", message: "foreign key violation" })).toBe(false);
    expect(isDuplicateRuleError(null)).toBe(false);
  });
});

describe("normalizeApplyResult", () => {
  it("maps the RPC's jsonb keys to camelCase counters", () => {
    expect(
      normalizeApplyResult({
        dry_run: false,
        examined: 412,
        vendor_filled: 87,
        fully_coded: 12,
        needs_facility: 75,
      }),
    ).toMatchObject({
      dryRun: false,
      examined: 412,
      vendorFilled: 87,
      fullyCoded: 12,
      needsFacility: 75,
    });
  });

  it("defaults to dryRun=true and zeroes when the payload is empty or garbage", () => {
    expect(normalizeApplyResult(null)).toMatchObject({
      dryRun: true,
      examined: 0,
      vendorFilled: 0,
      fullyCoded: 0,
      needsFacility: 0,
    });
    expect(normalizeApplyResult({ examined: "nope" }).examined).toBe(0);
  });
});

describe("describeApplyResult", () => {
  it("says skipped (not 'need a home') for manual-only bank account rows", () => {
    const msg = describeApplyResult({ examined: 3, vendorFilled: 0, fullyCoded: 1, needsFacility: 0, manualOnlySkipped: 2 });
    expect(msg).toBe("0 vendors matched, 1 fully coded, 0 need a home, 2 skipped: Bed Lease account is manual only");
    expect(msg).not.toMatch(/2 need a home/);
  });
  it("is unchanged when nothing was skipped", () => {
    expect(describeApplyResult({ examined: 1, vendorFilled: 1, fullyCoded: 0, needsFacility: 1, manualOnlySkipped: 0 })).not.toMatch(/skipped/);
  });
  it("normalizes manual_only_skipped (missing key = 0)", () => {
    expect(normalizeApplyResult({ manual_only_skipped: 4 }).manualOnlySkipped).toBe(4);
    expect(normalizeApplyResult({ examined: 1 }).manualOnlySkipped).toBe(0);
  });
  it("renders the summary line used in the import toast", () => {
    expect(
      describeApplyResult({ examined: 174, vendorFilled: 87, fullyCoded: 12, needsFacility: 75 }),
    ).toBe("87 vendors matched, 12 fully coded, 75 need a home");
  });

  it("singularises a lone vendor", () => {
    expect(
      describeApplyResult({ examined: 1, vendorFilled: 1, fullyCoded: 0, needsFacility: 1 }),
    ).toBe("1 vendor matched, 0 fully coded, 1 need a home");
  });

  it("says so when nothing matched", () => {
    expect(describeApplyResult({ examined: 0 })).toBe("no transactions matched a vendor rule");
    expect(describeApplyResult(null)).toBe("no transactions matched a vendor rule");
  });
});

describe("auto-coded origin detection", () => {
  const auto = { bank_transaction_id: "t1", notes: `${AUTO_CODED_NOTE_PREFIX}COSTCO` };
  const hand = { bank_transaction_id: "t2", notes: "Groceries for #23" };
  const blank = { bank_transaction_id: "t3", notes: null };

  it("recognises the prefix apply_vendor_rules writes", () => {
    expect(isAutoCodedAllocation(auto)).toBe(true);
    expect(isAutoCodedAllocation(hand)).toBe(false);
    expect(isAutoCodedAllocation(blank)).toBe(false);
    expect(isAutoCodedAllocation(undefined)).toBe(false);
  });

  it("extracts the rule pattern behind the coding", () => {
    expect(autoCodedRulePattern(auto)).toBe("COSTCO");
    expect(autoCodedRulePattern(hand)).toBeNull();
    // Prefix with nothing after it -> no pattern to report, not "".
    expect(autoCodedRulePattern({ notes: AUTO_CODED_NOTE_PREFIX })).toBeNull();
  });

  it("builds an O(1) transaction-id lookup", () => {
    const ids = autoCodedTransactionIds([auto, hand, blank, { notes: `${AUTO_CODED_NOTE_PREFIX}X` }]);
    expect(ids.has("t1")).toBe(true);
    expect(ids.has("t2")).toBe(false);
    expect(ids.size).toBe(1); // the id-less row is skipped
    expect(autoCodedTransactionIds(null).size).toBe(0);
  });
});
