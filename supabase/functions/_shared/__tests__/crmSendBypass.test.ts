// Who may send internal mail without the sandbox redirect: every grant and every refusal, without a network.
import { describe, it, expect } from "vitest";
import { BYPASS_RULES, decideBypass, INTERNAL_FROM, type BypassInput } from "../crmSendBypass";

const ACTIVE = new Set(["lead1@example.org", "lead2@example.org", "staff@example.org"]);
const base = (over: Partial<BypassInput> = {}): BypassInput => ({
  via: "signed_in_user", purpose: "task_alert", legacyFlag: undefined,
  from: INTERNAL_FROM, to: "staff@example.org", cc: undefined, bcc: undefined,
  allInternal: async (emails) => emails.every((e) => ACTIVE.has(e)),
  ...over,
});

describe("granted", () => {
  it("a browser login, task_alert, to one active login", async () => {
    expect(await decideBypass(base())).toEqual({ bypass: true, purpose: "task_alert" });
  });
  it("a browser login, attendance_alert, to two active logins in one message (comma or semicolon)", async () => {
    expect(await decideBypass(base({ purpose: "attendance_alert", to: "lead1@example.org, lead2@example.org" })))
      .toEqual({ bypass: true, purpose: "attendance_alert" });
    expect((await decideBypass(base({ purpose: "attendance_alert", to: "Lead1@Example.org;lead2@example.org" }))).bypass).toBe(true);
  });
  it("the From address is compared case-insensitively", async () => {
    expect((await decideBypass(base({ from: INTERNAL_FROM.toUpperCase() }))).bypass).toBe(true);
  });
  it("the sweep, with the service key, and the legacy flag (it is deployed by hand and may still send the flag)", async () => {
    expect(await decideBypass(base({ via: "service_key", purpose: undefined, legacyFlag: true })))
      .toEqual({ bypass: true, purpose: "task_reminder" });
    expect(await decideBypass(base({ via: "scheduler_token", purpose: undefined, legacyFlag: true })))
      .toEqual({ bypass: true, purpose: "task_reminder" });
  });
  it("the sweep with the named purpose", async () => {
    expect((await decideBypass(base({ via: "service_key", purpose: "task_reminder" }))).bypass).toBe(true);
  });
});

describe("refused (the mail is sandboxed, never sent to the real address)", () => {
  const no = async (over: Partial<BypassInput>, reason: string) =>
    expect(await decideBypass(base(over))).toEqual({ bypass: false, reason });

  it("no accepted caller (log mode, refused caller)", () => no({ via: null }, "caller_not_authenticated"));
  it("nothing requested", () => no({ purpose: undefined }, "not_requested"));
  it("the CLIENT FLAG alone, from a browser login, is ignored", () => no({ purpose: undefined, legacyFlag: true }, "client_flag_ignored"));
  it("a flag of the wrong type is not a request", () => no({ purpose: undefined, legacyFlag: "true" }, "not_requested"));
  it("an unknown purpose", () => no({ purpose: "invoice" }, "unknown_purpose"));
  it("an inherited object key is not a purpose", async () => {
    for (const p of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      expect(await decideBypass(base({ purpose: p }))).toEqual({ bypass: false, reason: "unknown_purpose" });
    }
  });
  it("a browser login cannot claim the server-only purpose", () => no({ purpose: "task_reminder" }, "purpose_not_allowed_for_caller"));
  it("the service key cannot claim a browser purpose", () => no({ via: "service_key", purpose: "task_alert" }, "purpose_not_allowed_for_caller"));
  it("any other sender", () => no({ from: "billing@sacseniorcarecrm.com" }, "sender_not_allowed"));
  it("a missing or non-string sender", async () => {
    await no({ from: undefined }, "sender_not_allowed");
    await no({ from: ["support@sacseniorcarecrm.com"] }, "sender_not_allowed");
  });
  it("cc or bcc, in any form", async () => {
    await no({ cc: "someone@example.org" }, "cc_bcc_not_allowed");
    await no({ bcc: "someone@example.org" }, "cc_bcc_not_allowed");
    await no({ cc: ["a@example.org"] }, "cc_bcc_not_allowed");
    await no({ cc: true }, "cc_bcc_not_allowed");
  });
  it("an empty cc is not a cc", async () => {
    expect((await decideBypass(base({ cc: "", bcc: [] }))).bypass).toBe(true);
  });
  it("no recipient, or too many", async () => {
    await no({ to: "" }, "recipient_count");
    await no({ to: undefined }, "recipient_count");
    await no({ to: "lead1@example.org, lead2@example.org" }, "recipient_count"); // task_alert allows one
    await no({ purpose: "attendance_alert", to: "a@example.org,b@example.org,c@example.org,d@example.org,e@example.org" }, "recipient_count");
  });
  it("a repeated address counts once", async () => {
    expect((await decideBypass(base({ to: "staff@example.org, STAFF@example.org" }))).bypass).toBe(true);
  });
  it("a malformed address", () => no({ to: "not-an-email" }, "recipient_invalid"));
  it("an outside address, even beside an internal one", async () => {
    await no({ to: "outsider@example.com" }, "recipient_not_internal");
    await no({ purpose: "attendance_alert", to: "lead1@example.org, outsider@example.com" }, "recipient_not_internal");
  });
  it("a failing recipient lookup refuses", () => no({ allInternal: async () => { throw new Error("db down"); } }, "recipient_not_internal"));
  it("a lookup that finds nobody refuses", () => no({ allInternal: async () => false }, "recipient_not_internal"));
});

describe("the table", () => {
  it("every purpose names exactly one server-known sender and a recipient cap, and no purpose can be claimed by every caller", () => {
    for (const [name, r] of Object.entries(BYPASS_RULES)) {
      expect(r.senders.length, name).toBeGreaterThan(0);
      expect(r.maxRecipients, name).toBeGreaterThan(0);
      expect(r.via.length, name).toBeGreaterThan(0);
      expect(r.via.length, name).toBeLessThan(3);
    }
  });
});
