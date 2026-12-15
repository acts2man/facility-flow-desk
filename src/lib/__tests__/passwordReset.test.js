import { describe, it, expect } from "vitest";
import { recoveryLinkFailed, isMissingSession, friendlyResetRequestError } from "@/lib/passwordReset";

describe("recoveryLinkFailed", () => {
  it("is true for the hash Supabase sends back on an expired or used link", () => {
    expect(recoveryLinkFailed("#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired")).toBe(true);
    expect(recoveryLinkFailed("error_description=x")).toBe(true);
  });
  it("is false for a good recovery link or no hash", () => {
    expect(recoveryLinkFailed("#access_token=abc&type=recovery")).toBe(false);
    expect(recoveryLinkFailed("")).toBe(false);
    expect(recoveryLinkFailed(undefined)).toBe(false);
  });
});

describe("isMissingSession", () => {
  it("matches the supabase-js error by name or message", () => {
    expect(isMissingSession({ name: "AuthSessionMissingError", message: "x" })).toBe(true);
    expect(isMissingSession({ message: "Auth session missing!" })).toBe(true);
    expect(isMissingSession({ message: "Password should be at least 6 characters" })).toBe(false);
  });
});

describe("friendlyResetRequestError", () => {
  it("explains the email rate limit in plain words", () => {
    const t = friendlyResetRequestError({ status: 429, message: "email rate limit exceeded" });
    expect(t).toMatch(/wait about an hour/);
    expect(friendlyResetRequestError({ message: "email rate limit exceeded" })).toBe(t);
    expect(friendlyResetRequestError({ message: "For security purposes, you can only request this after 52 seconds." })).toBe(t);
  });
  it("explains a network failure", () => {
    expect(friendlyResetRequestError(new TypeError("Failed to fetch"))).toMatch(/internet connection/);
  });
  it("passes any other message through", () => {
    expect(friendlyResetRequestError({ message: "Something else" })).toBe("Something else");
  });
});
