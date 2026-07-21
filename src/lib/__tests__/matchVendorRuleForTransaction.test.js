import { describe, it, expect } from "vitest";
import { matchVendorRuleForTransaction } from "@/lib/codingSort";

const rule = (over) => ({ active: true, match_type: "substring", ...over });

describe("matchVendorRuleForTransaction", () => {
  it("returns null for empty/invalid rule sets", () => {
    expect(matchVendorRuleForTransaction([], { description: "x" })).toBeNull();
    expect(matchVendorRuleForTransaction(null, { description: "x" })).toBeNull();
    expect(matchVendorRuleForTransaction(undefined, { description: "x" })).toBeNull();
  });

  it("ignores inactive rules and rules without a pattern", () => {
    const rules = [
      rule({ active: false, match_pattern: "PGANDE", category_id: "c1" }),
      rule({ match_pattern: "", category_id: "c2" }),
    ];
    expect(matchVendorRuleForTransaction(rules, { description: "PGANDE UTIL" })).toBeNull();
  });

  it("substring matches on whole words (\\b boundaries), not partial tokens", () => {
    const rules = [rule({ match_pattern: "PG", category_id: "utilities" })];
    // "PG" must NOT match inside "PGANDE"
    expect(matchVendorRuleForTransaction(rules, { description: "PGANDE PAYMENT" })).toBeNull();
    // but matches as a standalone word
    expect(matchVendorRuleForTransaction(rules, { description: "PG WATER" })?.category_id).toBe("utilities");
  });

  it("prefers vendor_name over description as the match text", () => {
    const rules = [rule({ match_pattern: "COSTCO", category_id: "supplies" })];
    const match = matchVendorRuleForTransaction(rules, { vendor_name: "COSTCO WHOLESALE", description: "irrelevant" });
    expect(match?.category_id).toBe("supplies");
  });

  it("supports exact match_type", () => {
    const rules = [rule({ match_type: "exact", match_pattern: "CITY OF SAC", category_id: "water" })];
    expect(matchVendorRuleForTransaction(rules, { description: "CITY OF SAC" })?.category_id).toBe("water");
    expect(matchVendorRuleForTransaction(rules, { description: "CITY OF SAC WATER" })).toBeNull();
  });

  it("supports regex match_type and ignores invalid patterns", () => {
    const good = [rule({ match_type: "regex", match_pattern: "amazon.*prime", category_id: "sub" })];
    expect(matchVendorRuleForTransaction(good, { description: "AMAZON PRIME MEMBERSHIP" })?.category_id).toBe("sub");
    const bad = [rule({ match_type: "regex", match_pattern: "([", category_id: "sub" })];
    expect(matchVendorRuleForTransaction(bad, { description: "anything" })).toBeNull();
  });

  it("returns the FIRST matching rule", () => {
    const rules = [
      rule({ match_pattern: "SAFEWAY", category_id: "first" }),
      rule({ match_pattern: "SAFEWAY", category_id: "second" }),
    ];
    expect(matchVendorRuleForTransaction(rules, { description: "SAFEWAY STORE" })?.category_id).toBe("first");
  });
});
