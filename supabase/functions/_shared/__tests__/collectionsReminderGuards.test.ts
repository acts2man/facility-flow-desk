import { describe, it, expect } from "vitest";
import {
  isSendableEmail,
  isMalformedAddressError,
  malformedAddressInvoiceIds,
  unverifiedJwtRole,
} from "../collectionsReminderGuards.ts";

describe("isSendableEmail", () => {
  it("accepts plain addresses", () => {
    for (const a of ["payer@example.com", "first.last+bill@mail.example.org", "  sacam6@cepsonline.org  ", "A.B@Gmail.COM"]) {
      expect(isSendableEmail(a)).toBe(true);
    }
  });

  it("rejects the shapes Resend rejects with 'Invalid `to` field'", () => {
    for (const a of [
      "call the son - daughter will pay",   // a phrase in place of an address (seen live)
      "John Smith",                          // bare name
      "a@b.com, c@d.com",                    // two addresses in one field
      "a@b.com; c@d.com",
      "payer@example",                       // no TLD
      "payer@@example.com",
      "pay er@example.com",
      "payer@.com",
      "",
      null,
      undefined,
    ]) {
      expect(isSendableEmail(a as any)).toBe(false);
    }
  });
});

describe("malformedAddressInvoiceIds", () => {
  const resendErr = 'Error: resend error: {"statusCode":422,"name":"validation_error","message":"Invalid `to` field. The email address needs to follow the `email@example.com` or `Name <email@example.com>` format."}';

  it("collects only failed rows whose error is Resend's bad-recipient error", () => {
    const ids = malformedAddressInvoiceIds([
      { invoice_id: "a", status: "failed", error: resendErr },
      { invoice_id: "b", status: "failed", error: "Error: pdf download failed" },
      { invoice_id: "c", status: "sent", error: null },
      { invoice_id: "d", status: "skipped_already_claimed", error: resendErr },
      { invoice_id: null, status: "failed", error: resendErr },
    ]);
    expect([...ids]).toEqual(["a"]);
  });

  it("handles no rows", () => {
    expect(malformedAddressInvoiceIds(null).size).toBe(0);
    expect(isMalformedAddressError(null)).toBe(false);
  });
});

describe("unverifiedJwtRole", () => {
  const b64url = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const jwt = (payload: unknown) => `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url(payload)}.sig`;

  it("reads the role claim", () => {
    expect(unverifiedJwtRole(jwt({ iss: "supabase", role: "service_role" }))).toBe("service_role");
    expect(unverifiedJwtRole(jwt({ role: "authenticated", sub: "u1" }))).toBe("authenticated");
  });

  it("returns null for non-JWTs", () => {
    expect(unverifiedJwtRole("sb_secret_abc")).toBeNull();
    expect(unverifiedJwtRole("a.%%%.c")).toBeNull();
    expect(unverifiedJwtRole(jwt({ sub: "no-role" }))).toBeNull();
  });
});
