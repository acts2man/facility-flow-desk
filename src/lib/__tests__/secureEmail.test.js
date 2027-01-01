// Protected email: the browser rules (secureEmail.js) and the send function's rules (pauboxMail.ts) agree.
import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import * as browser from "@/lib/secureEmail";
import * as server from "../../../supabase/functions/_shared/pauboxMail.ts";
import { buildDraftPayload } from "@/lib/communicationDrafts";

const ADDRESSES = [
  "a@anthem.com", "A <a@Email.Anthem.com>", "b@elevancehealth.com", "c@carelon.com", "d@wellpoint.com", "e@chcahealth.org", "f@mastercareplan.com",
  "a@notanthem.com", "a@anthem.com.evil.test", "x@example.test", "", null,
  "billing@inbox.sacseniorcarecrm.com", "Billing <Billing@sacseniorcarecrm.com>", "billing@secure.sacseniorcarecrm.com",
  "office@company.test", "x@evil-sacseniorcarecrm.com",
];

vi.mock("@/api/base44Client", () => ({ base44: {}, default: {} }));

describe("browser and server agree", () => {
  it("constants", () => {
    for (const k of ["SECURE_DOMAIN", "SECURE_EMAIL_MODE_KEY", "ALWAYS_PROTECTED_DOMAINS"]) expect(browser[k]).toEqual(server[k]);
  });
  it.each(ADDRESSES)("%s", (a) => {
    expect(browser.isAlwaysProtected(a)).toBe(server.isAlwaysProtected(a));
    expect(browser.secureTwin(a)).toBe(server.secureTwin(a));
  });
  it.each(["on", " ON ", "test", "off", "", null, "yes"])("mode %s", (v) => {
    expect(browser.parseSecureMode(v)).toBe(server.parseSecureMode(v));
  });
  it("matches what is expected of a few", () => {
    expect(server.isAlwaysProtected("a@email.anthem.com")).toBe(true);
    expect(server.isAlwaysProtected("a@chcahealth.org")).toBe(true);
    expect(server.isAlwaysProtected("a@mastercareplan.com")).toBe(true);
    expect(server.isAlwaysProtected("a@notanthem.com")).toBe(false);
    expect(server.secureTwin("Billing <billing@inbox.sacseniorcarecrm.com>")).toBe("billing@secure.sacseniorcarecrm.com");
    expect(server.secureTwin("office@company.test")).toBe(null);
  });
});

describe("decideProtection", () => {
  const d = (o) => server.decideProtection({ mode: "on", requested: false, recipients: ["x@example.test"], threadProtected: false, ...o });
  it("off: ordinary mail is untouched, protected mail is refused", () => {
    expect(d({ mode: "off", recipients: ["a@anthem.com"] }).send).toBe("plain");
    expect(d({ mode: "off", requested: true }).send).toBe("refuse");
  });
  it("test: only ticked or already protected", () => {
    expect(d({ mode: "test", recipients: ["a@anthem.com"] }).send).toBe("plain");
    expect(d({ mode: "test", requested: true })).toEqual({ send: "protected", reason: "requested" });
    expect(d({ mode: "test", threadProtected: true })).toEqual({ send: "protected", reason: "conversation" });
  });
  it("on: Anthem is always protected", () => {
    expect(d({})).toEqual({ send: "plain" });
    expect(d({ recipients: ["x@example.test", "a@anthem.com"] })).toEqual({ send: "protected", reason: "always" });
  });
  it("unknown facts refuse only what may need protection", () => {
    expect(d({ mode: null }).send).toBe("plain");
    expect(d({ mode: null, recipients: ["a@anthem.com"] }).send).toBe("refuse");
    expect(d({ mode: null, requested: true }).send).toBe("refuse");
    expect(d({ threadProtected: null }).send).toBe("refuse");
    expect(d({ threadProtected: null, requested: true }).send).toBe("protected");
  });
});

describe("protectedState", () => {
  const s = (o) => browser.protectedState({ mode: "on", functionalRole: "resident_services_coordinator", ticked: false, recipients: "", conversationProtected: false, fromEmail: "billing@inbox.sacseniorcarecrm.com", ...o });
  it("hidden when off; in test only for the people who may change settings", () => {
    expect(s({ mode: "off", ticked: true }).visible).toBe(false);
    expect(s({ mode: "test" }).visible).toBe(false);
    expect(s({ mode: "test", functionalRole: "executive_director" }).visible).toBe(true);
    expect(s({ mode: "test", conversationProtected: true })).toMatchObject({ visible: true, locked: true, on: true });
  });
  it("locked for Anthem when on, free otherwise", () => {
    expect(s({ recipients: "x@example.test, a@anthem.com" })).toMatchObject({ locked: true, on: true });
    expect(s({ ticked: true })).toMatchObject({ locked: false, on: true });
    expect(s({ ticked: true }).note).toContain("billing@secure.sacseniorcarecrm.com");
  });
  it("says so when the inbox has no protected address", () => {
    expect(s({ recipients: "a@anthem.com", fromEmail: "office@company.test" }).note).toMatch(/will not send/);
  });
});

it("protected conversations and our own twins are recognised", () => {
  expect(browser.isProtectedConversation([{ from_email: "x@example.test", to_email: "Billing <billing@secure.sacseniorcarecrm.com>" }])).toBe(true);
  expect(browser.isProtectedConversation([{ to_email: "billing@inbox.sacseniorcarecrm.com" }])).toBe(false);
  expect(browser.withSecureTwins(["billing@inbox.sacseniorcarecrm.com", null, "x@example.test"]))
    .toEqual(["billing@inbox.sacseniorcarecrm.com", "x@example.test", "billing@secure.sacseniorcarecrm.com"]);
});

it("a draft names the new column only while protected email is on", () => {
  expect(buildDraftPayload({ userId: "u" })).not.toHaveProperty("is_protected");
  expect(buildDraftPayload({ userId: "u", isProtected: true }).is_protected).toBe(true);
});

it("both email windows send the tick", () => {
  for (const f of ["src/components/communications/ComposeEmailModal.jsx", "src/components/communications/composer/ThreadComposer.jsx"]) {
    const t = fs.readFileSync(f, "utf8");
    expect(t).toContain("protected: protection.on || protectedTicked || undefined");
    expect(t).toContain("<ProtectedEmailToggle");
  }
});
