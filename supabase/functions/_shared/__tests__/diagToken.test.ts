// The Stripe diagnostic gate, asserted without a deploy.

import { describe, it, expect } from "vitest";
import { diagTokenOk, DIAG_TOKEN_ENV, MIN_DIAG_TOKEN_LENGTH, timingSafeEqual } from "../diagToken.ts";

// Test-only value; not a real token.
const CONFIGURED = "t".repeat(MIN_DIAG_TOKEN_LENGTH + 8);

describe("diagTokenOk", () => {
  it("opens only on an exact match", () => {
    expect(diagTokenOk(CONFIGURED, CONFIGURED)).toBe(true);
    expect(diagTokenOk(CONFIGURED.slice(1) + "x", CONFIGURED)).toBe(false);
    expect(diagTokenOk(CONFIGURED + "x", CONFIGURED)).toBe(false);
  });
  it("stays closed when the header is missing", () => {
    expect(diagTokenOk(null, CONFIGURED)).toBe(false);
    expect(diagTokenOk("", CONFIGURED)).toBe(false);
  });
  it("stays closed when the secret is unset, empty or too short — even if the header matches", () => {
    expect(diagTokenOk("", "")).toBe(false);
    expect(diagTokenOk(undefined, undefined)).toBe(false);
    expect(diagTokenOk("short", "short")).toBe(false);
  });
  it("reads the documented secret name", () => {
    expect(DIAG_TOKEN_ENV).toBe("STRIPE_DIAG_TOKEN");
  });
});

describe("timingSafeEqual", () => {
  it("compares strings", () => {
    expect(timingSafeEqual("abc", "abc")).toBe(true);
    expect(timingSafeEqual("abc", "abd")).toBe(false);
    expect(timingSafeEqual("abc", "abcd")).toBe(false);
  });
});
