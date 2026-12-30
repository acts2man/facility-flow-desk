import { describe, it, expect } from "vitest";
import { estimateCostUsd } from "../../../supabase/functions/_shared/askAiUsage.ts";

const u = { turns: 2, input: 1_000_000, output: 100_000, cacheRead: 0, cacheWrite: 0 };
describe("askAiUsage", () => {
  it("prices a known model", () => {
    expect(estimateCostUsd("claude-sonnet-4-6", u)).toBeCloseTo(4.5, 5);
    expect(estimateCostUsd("claude-sonnet-5-5", u)).toBeCloseTo(3, 5);
  });
  it("cache reads are cheaper", () => {
    const c = { ...u, input: 0, cacheRead: 1_000_000, output: 0 };
    expect(estimateCostUsd("claude-sonnet-4-6", c)).toBeCloseTo(0.3, 5);
  });
  it("unknown model gives null", () => {
    expect(estimateCostUsd("mystery", u)).toBeNull();
  });
});
