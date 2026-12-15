// analyze-receipt is hand-deployed, so the repo file must be the LIVE function plus only the sec-C guards.
// The archived rollback copy is live v67 as read on 2026-12-12; every line of it must still be in index.ts.
// Anything the file adds beyond that must be a sec-C addition (so a future edit cannot silently re-base it on stale code).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const live = readFileSync("supabase/rollbacks/edge-functions/analyze-receipt.live-v67.index.ts.txt", "utf8").split("\n");
const now = readFileSync("supabase/functions/analyze-receipt/index.ts", "utf8").split("\n");

describe("analyze-receipt = live v67 + sec-C guards", () => {
  it("keeps every live line (the only live line the guard replaces is the unbounded objectPath)", () => {
    const replaced = new Set(["      const objectPath = normalizeObjectPath(receipt_path);"]);
    const have = new Set(now);
    const missing = live.filter((l) => l.trim() !== "" && !replaced.has(l) && !have.has(l));
    expect(missing, missing.join("\n")).toEqual([]);
  });
  it("adds nothing outside the three marked guards and the header/import", () => {
    const liveSet = new Set(live);
    const added = now.filter((l) => l.trim() !== "" && !liveSet.has(l));
    expect(added.length).toBeLessThan(45);
    expect(added.some((l) => /anthropic|prompt|system/i.test(l) && !/sec-C|claim/i.test(l))).toBe(false);
  });
  it("carries the prompt rules live has (v3 coding rules, receipt-total sum, 2000 tokens)", () => {
    const text = now.join("\n");
    expect(text).toContain("amounts MUST sum to the RECEIPT total");
    expect(text).toContain("max_tokens: 2000");
    expect(text).toContain("claude-sonnet-4-6");
  });
  it("marks all three additions", () => {
    const text = now.join("\n");
    for (const tag of ["sec-C 1", "sec-C 2", "sec-C 3"]) expect(text).toContain(tag);
  });
});
