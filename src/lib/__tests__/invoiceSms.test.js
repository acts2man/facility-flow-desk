import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  SMS_FEATURE_ENABLED,
  SMS_OPT_OUT,
  collectSmsRecipients,
  composePayLinkSms,
  formatPhone,
  formatSmsAmount,
  normalizePhone,
  smsSegments,
  buildSmsSendPayload,
  validateSmsSendRequest,
  PHONE_REASONS,
} from "../invoiceSms";
import {
  resolveSmsProvider,
  resolveSmsDestination,
  sandboxPrefixSms,
  toE164,
  SMS_NOT_CONFIGURED,
} from "../../../supabase/functions/_shared/smsProvider.ts";

describe("the feature is built but deliberately not connected", () => {
  it("SMS_FEATURE_ENABLED is false, so no staff-facing control is shown", () => {
    expect(SMS_FEATURE_ENABLED).toBe(false);
  });

  it("a fully valid request is still refused, with a reason a person can act on", () => {
    const r = validateSmsSendRequest({
      allowed: true,
      eligible: true,
      phone: "(916) 555-0147",
      url: "https://sacseniorcarecrm.com/pay/tok",
    });
    expect(r.ok).toBe(false);
    expect(r.code).toBe("sms_not_configured");
    expect(r.reason).toMatch(/not set up yet/i);
  });

  it("the server refuses independently of the client flag", () => {
    const r = resolveSmsProvider(() => undefined);
    expect(r.configured).toBe(false);
    expect(r.error).toBe(SMS_NOT_CONFIGURED);
    expect(r.detail).toMatch(/TELNYX_API_KEY/);
  });

  it("fails closed on a half-configured provider", () => {
    const keyOnly = resolveSmsProvider((k) => (k === "TELNYX_API_KEY" ? "abc" : undefined));
    expect(keyOnly.configured).toBe(false);
    const fromOnly = resolveSmsProvider((k) => (k === "TELNYX_SMS_FROM" ? "+19165550100" : undefined));
    expect(fromOnly.configured).toBe(false);
    const blank = resolveSmsProvider((k) =>
      k === "TELNYX_API_KEY" ? "   " : k === "TELNYX_SMS_FROM" ? "+19165550100" : undefined,
    );
    expect(blank.configured).toBe(false);
  });

  it("configures once both secrets are present — connecting it is not a code change", () => {
    const r = resolveSmsProvider((k) =>
      k === "TELNYX_API_KEY" ? "KEY" : k === "TELNYX_SMS_FROM" ? "(916) 555-0100" : undefined,
    );
    expect(r.configured).toBe(true);
    expect(r.provider.name).toBe("telnyx");
    expect(r.provider.from).toBe("+19165550100");
  });
});

describe("phone normalization", () => {
  it("accepts the shapes staff actually type", () => {
    for (const raw of ["9165550147", "(916) 555-0147", "916-555-0147", "+1 916 555 0147", "1 (916) 555.0147"]) {
      expect(normalizePhone(raw)).toEqual({ ok: true, e164: "+19165550147", reason: null });
    }
  });

  it("drops an extension rather than texting the extension digits", () => {
    expect(normalizePhone("916-555-0147 x204").e164).toBe("+19165550147");
    expect(normalizePhone("9165550147 ext. 9").e164).toBe("+19165550147");
  });

  it("refuses what cannot receive a text", () => {
    expect(normalizePhone("").reason).toBe(PHONE_REASONS.empty);
    expect(normalizePhone("   ").reason).toBe(PHONE_REASONS.empty);
    expect(normalizePhone("555-0147").ok).toBe(false);
    expect(normalizePhone("123456789012").reason).toBe(PHONE_REASONS.tooLong);
    expect(normalizePhone("1165550147").reason).toBe(PHONE_REASONS.badArea);   // area code starts 1
    expect(normalizePhone("9161550147").reason).toBe(PHONE_REASONS.badExchange); // exchange starts 1
    expect(normalizePhone(null).ok).toBe(false);
    expect(normalizePhone(undefined).ok).toBe(false);
  });

  it("formats for display without losing the original on bad input", () => {
    expect(formatPhone("9165550147")).toBe("(916) 555-0147");
    expect(formatPhone("nonsense")).toBe("nonsense");
  });

  it("the server backstop agrees with the client", () => {
    expect(toE164("(916) 555-0147")).toBe("+19165550147");
    expect(toE164("1165550147")).toBeNull();
    expect(toE164("")).toBeNull();
  });
});

describe("who is offered", () => {
  const resident = {
    id: "r1",
    first_name: "Ada",
    last_name: "Lovelace",
    responsible_party_name: "Byron Lovelace",
    responsible_party_phone: "916-555-0200",
    sms_phone: "",
  };

  it("leads with the billing contact, because this is an invoice", () => {
    const out = collectSmsRecipients({
      resident,
      billingProfiles: [{ billing_contact_name: "Ann Payer", billing_contact_phone: "9165550100" }],
    });
    expect(out[0].e164).toBe("+19165550100");
    expect(out[0].label).toBe("Ann Payer — Billing contact");
    expect(out[1].e164).toBe("+19165550200");
    expect(out[1].label).toBe("Byron Lovelace — Responsible party");
  });

  it("de-duplicates one number held in two places", () => {
    const out = collectSmsRecipients({
      resident,
      billingProfiles: [{ billing_contact_phone: "(916) 555-0200" }],
    });
    expect(out).toHaveLength(1);
    expect(out[0].source).toBe("Billing contact");
  });

  it("never offers a number that would fail to send", () => {
    const out = collectSmsRecipients({
      resident: { ...resident, responsible_party_phone: "555" },
      billingProfiles: [{ billing_contact_phone: "" }, { billing_contact_phone: null }],
      residentContacts: [{ name: "X", phone: "not a phone" }],
    });
    expect(out).toHaveLength(0);
  });

  it("skips a soft-deleted billing profile", () => {
    const out = collectSmsRecipients({
      resident: { ...resident, responsible_party_phone: "" },
      billingProfiles: [{ billing_contact_phone: "9165550100", is_soft_deleted: true }],
    });
    expect(out).toHaveLength(0);
  });

  it("uses a contact's relationship as its label", () => {
    const out = collectSmsRecipients({
      resident: { ...resident, responsible_party_phone: "" },
      residentContacts: [{ name: "Grace H", relationship: "Daughter", phone: "9165550300" }],
    });
    expect(out[0].label).toBe("Grace H — Daughter");
  });

  it("handles no resident at all", () => {
    expect(collectSmsRecipients()).toEqual([]);
    expect(collectSmsRecipients({ resident: null })).toEqual([]);
  });
});

describe("the message", () => {
  const invoice = { id: "i1", number: "LLC01-INV-2026-0042", balance: 1234.5 };
  const resident = { first_name: "Ada", last_name: "Lovelace" };
  const url = "https://sacseniorcarecrm.com/pay/abc123";

  it("carries the invoice, the resident, the balance and the link", () => {
    const text = composePayLinkSms({ invoice, resident, url });
    expect(text).toContain("LLC01-INV-2026-0042");
    expect(text).toContain("Ada Lovelace");
    expect(text).toContain("$1,234.50");
    expect(text).toContain(url);
  });

  it("carries an opt-out, which US A2P campaigns require", () => {
    expect(composePayLinkSms({ invoice, resident, url })).toContain(SMS_OPT_OUT);
  });

  it("carries nothing clinical and no date of birth or address", () => {
    const text = composePayLinkSms({
      invoice,
      resident: { ...resident, date_of_birth: "1815-12-10", address: "12 Byron St", diagnosis: "dementia" },
      url,
    });
    expect(text).not.toMatch(/1815|Byron St|dementia/);
  });

  it("degrades without a number or a balance instead of printing junk", () => {
    const text = composePayLinkSms({ invoice: { id: "i" }, resident: {}, url });
    expect(text).toContain("Invoice.");
    expect(text).not.toMatch(/undefined|NaN|null/);
  });

  it("formats whole amounts without cents", () => {
    expect(formatSmsAmount(1200)).toBe("$1,200");
    expect(formatSmsAmount(1200.4)).toBe("$1,200.40");
    expect(formatSmsAmount("nope")).toBe("");
  });

  it("counts segments honestly, including the unicode penalty", () => {
    expect(smsSegments("hello").encoding).toBe("GSM-7");
    expect(smsSegments("hello").segments).toBe(1);
    expect(smsSegments("a".repeat(161)).segments).toBe(2);
    // An em dash is not GSM-7, so the whole message becomes UCS-2 (70/segment).
    const uni = smsSegments("a".repeat(80) + "—");
    expect(uni.encoding).toBe("UCS-2");
    expect(uni.segments).toBeGreaterThan(1);
  });

  it("the real message fits inside two segments", () => {
    const count = smsSegments(composePayLinkSms({ invoice, resident, url }));
    expect(count.segments).toBeLessThanOrEqual(2);
  });
});

describe("the send request", () => {
  const ok = { allowed: true, eligible: true, phone: "9165550147", url: "https://x/pay/t" };

  it("refuses an unauthorized caller first", () => {
    const r = validateSmsSendRequest({ ...ok, allowed: false });
    expect(r.code).toBe("not_authorized");
  });

  it("refuses an ineligible invoice, reusing the pay-link reason", () => {
    const r = validateSmsSendRequest({ ...ok, eligible: false, eligibilityReason: "Invoice already paid" });
    expect(r.code).toBe("not_eligible");
    expect(r.reason).toBe("Invoice already paid");
  });

  it("refuses a bad number before any provider is involved", () => {
    expect(validateSmsSendRequest({ ...ok, phone: "555" }).code).toBe("bad_phone");
  });

  it("refuses with no link", () => {
    expect(validateSmsSendRequest({ ...ok, url: "" }).code).toBe("no_link");
  });

  it("sends type sms and never an email field", () => {
    const p = buildSmsSendPayload({ phone: "(916) 555-0147", text: "hi", invoice: { id: "i1" } });
    expect(p.type).toBe("sms");
    expect(p.to_phone).toBe("+19165550147");
    for (const k of ["subject", "body_html", "cc", "bcc", "attachment_urls", "to_email", "from_email"]) {
      expect(p).not.toHaveProperty(k);
    }
  });
});

describe("the sandbox applies to texts too", () => {
  it("sends to the real number when the sandbox is off", () => {
    const d = resolveSmsDestination("9165550147", false, "");
    expect(d).toMatchObject({ ok: true, to: "+19165550147", redirected: false });
  });

  it("redirects when the sandbox is armed", () => {
    const d = resolveSmsDestination("9165550147", true, "9165559999");
    expect(d).toMatchObject({ ok: true, to: "+19165559999", redirected: true, realTo: "+19165550147" });
  });

  it("sends NOTHING when armed with no redirect configured", () => {
    const d = resolveSmsDestination("9165550147", true, "");
    expect(d.ok).toBe(false);
    expect(d.error).toBe("sandbox_on_but_no_redirect_phone_configured");
  });

  it("refuses a bad recipient at the server too", () => {
    expect(resolveSmsDestination("555", false, "").error).toBe("sms_bad_recipient");
  });

  it("marks a redirected text so it is never mistaken for a real one", () => {
    expect(sandboxPrefixSms("Pay here", "+19165550147")).toBe("[SANDBOX->+19165550147] Pay here");
  });
});

describe("the shared send function is changed surgically", () => {
  const SRC = fs.readFileSync(
    path.join(process.cwd(), "supabase/functions/crm-send-messages/index.ts"),
    "utf8",
  );

  it("the provider path stays off until the SMS_SEND_ENABLED secret is true (live answered sms_not_enabled)", () => {
    const gate = SRC.indexOf('Deno.env.get("SMS_SEND_ENABLED")');
    const provider = SRC.indexOf("resolveSmsProvider((k)");
    expect(gate).toBeGreaterThan(-1);
    expect(provider).toBeGreaterThan(gate);
    expect(SRC).toContain('return json({ error: "sms_not_enabled" })');
  });

  it("the SMS branch returns before any email work", () => {
    const branch = SRC.indexOf('if (p.type === "sms")');
    const resend = SRC.indexOf("https://api.resend.com/emails");
    expect(branch).toBeGreaterThan(-1);
    expect(resend).toBeGreaterThan(branch);
  });

  it("the email payload contract is untouched", () => {
    expect(SRC).toContain('channel: "email"');
    expect(SRC).toContain("resend_id: sent.id");
    expect(SRC).toContain("sandbox_on_but_no_redirect_email_configured");
  });

  it("returns message_id, which crmSendResult already accepts as proof of a send", () => {
    expect(SRC).toContain("message_id: result.id");
    const helper = fs.readFileSync(path.join(process.cwd(), "src/lib/crmSendResult.js"), "utf8");
    expect(helper).toContain('"message_id"');
  });

  it("logs the text as channel sms without needing a phone column", () => {
    expect(SRC).toContain('channel: "sms"');
    expect(SRC).toContain("raw_payload_json");
  });

  it("is declared in config.toml with verify_jwt off (database callers have no login), so a merge deploys it", () => {
    const cfg = fs.readFileSync(path.join(process.cwd(), "supabase/config.toml"), "utf8");
    expect(cfg).toMatch(/\[functions\.crm-send-messages\]\s*\nverify_jwt = false/);
  });
});
