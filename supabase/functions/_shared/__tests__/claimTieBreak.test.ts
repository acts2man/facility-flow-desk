// The no-index fallback in send-collections-reminders: when two runs both see
// each other's claim for the same invoice, exactly ONE of them must keep
// going. Pure decision only; this says nothing about real concurrency.
import { describe, it, expect } from "vitest";
import { claimYieldsTo } from "../collectionsReminderGuards.ts";

const a = { id: "b6f1-aaaa", created_at: "2026-10-28T16:20:00.100Z" };
const b = { id: "0c2e-bbbb", created_at: "2026-10-28T16:20:00.250Z" };

describe("claimYieldsTo (symmetric overlap)", () => {
  it("when both runs see both claims, exactly one backs off", () => {
    const aBacksOff = claimYieldsTo(a, b);
    const bBacksOff = claimYieldsTo(b, a);
    expect(aBacksOff !== bBacksOff).toBe(true);
    expect(bBacksOff).toBe(true); // the later claim yields
  });

  it("same created_at: the id decides, still exactly one", () => {
    const x = { id: "1111", created_at: "2026-10-28T16:20:00.000Z" };
    const y = { id: "2222", created_at: "2026-10-28T16:20:00.000Z" };
    expect(claimYieldsTo(x, y) !== claimYieldsTo(y, x)).toBe(true);
    expect(claimYieldsTo(y, x)).toBe(true);
  });

  it("a claim never yields to itself", () => {
    expect(claimYieldsTo(a, a)).toBe(false);
  });

  it("missing created_at sorts last (yields), so a malformed row never wins by accident", () => {
    expect(claimYieldsTo({ id: "z", created_at: null }, a)).toBe(true);
    expect(claimYieldsTo(a, { id: "z", created_at: null })).toBe(false);
  });
});
