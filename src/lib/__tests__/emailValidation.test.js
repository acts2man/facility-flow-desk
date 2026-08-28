import { describe, it, expect } from "vitest";
import { isBlankOrValidEmail, emailError, EMAIL_ERROR_MESSAGE } from "@/lib/emailValidation";

describe("isBlankOrValidEmail", () => {
  it("accepts blank — these fields are optional", () => {
    expect(isBlankOrValidEmail("")).toBe(true);
    expect(isBlankOrValidEmail("   ")).toBe(true);
    expect(isBlankOrValidEmail(null)).toBe(true);
    expect(isBlankOrValidEmail(undefined)).toBe(true);
  });

  it("accepts ordinary addresses", () => {
    for (const value of [
      "billing@example.com",
      "first.last+tag@sub.example.co.uk",
      "  spaced@example.com  ",
    ]) {
      expect(isBlankOrValidEmail(value)).toBe(true);
    }
  });

  // The reason this validator exists: notes were being typed into the email
  // columns. New saves must be rejected (existing rows are left alone).
  it("rejects prose typed into an email field", () => {
    for (const value of [
      "sends money order",
      "call the daughter",
      "no email",
      "billing@example",
      "billing.example.com",
      "two@addresses@example.com",
    ]) {
      expect(isBlankOrValidEmail(value)).toBe(false);
    }
  });
});

describe("emailError", () => {
  it("returns null when the value is acceptable", () => {
    expect(emailError("")).toBeNull();
    expect(emailError("billing@example.com")).toBeNull();
  });

  it("returns the inline message when the value is not an address", () => {
    expect(emailError("sends money order")).toBe(EMAIL_ERROR_MESSAGE);
    expect(EMAIL_ERROR_MESSAGE).toBe("Enter a valid email address, or leave blank");
  });
});
