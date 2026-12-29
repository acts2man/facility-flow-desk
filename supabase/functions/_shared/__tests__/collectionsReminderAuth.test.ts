// Who may call send-collections-reminders: every accept and every refuse, pure, no network.
// Accepted: the function's own service key; a signed-in login (active, not banned, exactly one role row) in one of five
// roles. NOT accepted: the anon key, any JWT that merely claims service_role, the apikey header, compliance_manager, an
// inactive/banned/ambiguous/role-less login. Since 2026-12-16 the scheduled run (cron job 33) also gets in with body.cron_token
// equal to the CRON_TOKEN secret; the send-invoices sweep fields still give no way in.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { decideCollectionsReminderCaller, COLLECTIONS_REMINDER_ROLES, primaryRoleAllowed, NOT_ALLOWED_BODY } from "../collectionsReminderAuth";
import type { CallerCheck, CallerInput } from "../collectionsReminderAuth";
import { INVOICE_SEND_ROLES } from "../invoiceSendAuth";
import { BILLING_WRITE_ROLES } from "../../../../src/lib/permissions.js";

const ANON = "sb_publishable_anon-key-value", SERVICE = "service-key-value";
const NOW = Date.parse("2026-11-30T12:00:00Z");
const b64u = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (payload: Record<string, unknown>) => `${b64u({ alg: "HS256", typ: "JWT" })}.${b64u(payload)}.c2ln`;
const VAULT_JWT = jwt({ iss: "supabase", role: "service_role", exp: 4102444800 });
const ANON_JWT = jwt({ iss: "supabase", role: "anon", exp: 4102444800 });
const USER_JWT = jwt({ sub: "u1", role: "authenticated" });
const FORGED = `${b64u({ alg: "none", typ: "JWT" })}.${b64u({ role: "service_role" })}.`;
const ALLOWED = ["executive_director", "app_manager", "office_manager", "accounting_manager", "resident_services_coordinator"];
const ok = (roles: string[], over: Partial<CallerCheck> = {}): CallerCheck => ({ active: true, bannedUntil: null, roles, ...over });
const base = (over: Partial<CallerInput> = {}): CallerInput => ({
  bearer: "", anonKey: ANON, serviceKey: SERVICE, lookupUser: async () => null, nowMs: NOW, ...over,
});
const lookupAny = async () => ok(["accounting_manager"]); // worst case: Auth "accepts" any token as an allowed login

describe("accepted", () => {
  it("the function's own service key", async () => {
    expect(await decideCollectionsReminderCaller(base({ bearer: SERVICE }))).toEqual({ ok: true, via: "service_key" });
  });
  for (const role of ALLOWED) {
    it(`a signed-in ${role}`, async () => {
      const d = await decideCollectionsReminderCaller(base({ bearer: USER_JWT, lookupUser: async () => ok([role], { email: "a@x.test" }) }));
      expect(d).toEqual({ ok: true, via: "signed_in_user", email: "a@x.test" });
    });
  }
  it("role text is trimmed and lower-cased before comparing", async () => {
    expect((await decideCollectionsReminderCaller(base({ bearer: USER_JWT, lookupUser: async () => ok([" App_Manager "]) }))).ok).toBe(true);
  });
  it("a ban date in the past is not a ban", async () => {
    expect((await decideCollectionsReminderCaller(base({ bearer: USER_JWT, lookupUser: async () => ok(["app_manager"], { bannedUntil: "2020-01-01T00:00:00Z" }) }))).ok).toBe(true);
  });
});

describe("the scheduled run (cron_token)", () => {
  const CT = "configured-cron-token";
  it("accepted when equal to the configured CRON_TOKEN, whatever the bearer (the vault JWT included)", async () => {
    expect(await decideCollectionsReminderCaller(base({ bearer: VAULT_JWT, cronToken: CT, configuredCronToken: CT }))).toEqual({ ok: true, via: "cron_token" });
    expect(await decideCollectionsReminderCaller(base({ cronToken: CT, configuredCronToken: CT }))).toEqual({ ok: true, via: "cron_token" });
  });
  it("a wrong token falls through to the normal rules (vault JWT still refused)", async () => {
    expect(await decideCollectionsReminderCaller(base({ bearer: VAULT_JWT, cronToken: "wrong", configuredCronToken: CT, lookupUser: lookupAny })))
      .toEqual({ ok: false, reason: "invalid_token" });
  });
  it("an unset or empty secret accepts nothing, even an empty token", async () => {
    for (const configured of ["", null, undefined]) {
      expect((await decideCollectionsReminderCaller(base({ cronToken: "", configuredCronToken: configured }))).ok).toBe(false);
      expect((await decideCollectionsReminderCaller(base({ cronToken: "x", configuredCronToken: configured }))).ok).toBe(false);
    }
  });
  it("a non-string token is refused", async () => {
    for (const t of [123, null, {}, [CT], true]) {
      expect((await decideCollectionsReminderCaller(base({ cronToken: t, configuredCronToken: CT }))).ok).toBe(false);
    }
  });
});

describe("refused", () => {
  const refuse = async (i: CallerInput, reason: string) => expect(await decideCollectionsReminderCaller(i)).toEqual({ ok: false, reason });
  it("no credential", () => refuse(base(), "no_credentials"));
  it("the anon key, byte-equal", () => refuse(base({ bearer: ANON, lookupUser: lookupAny }), "anon_key"));
  it("an anon-role JWT even when Auth would accept it", () => refuse(base({ bearer: ANON_JWT, lookupUser: lookupAny }), "anon_key"));
  it("a service_role-CLAIMING JWT that is not the service key, even when Auth would accept it", () => refuse(base({ bearer: VAULT_JWT, lookupUser: lookupAny }), "invalid_token"));
  it("the forged alg:none service_role token", () => refuse(base({ bearer: FORGED, lookupUser: lookupAny }), "invalid_token"));
  it("an unset service key accepts nothing (empty bearer cannot match an empty key)", () => refuse(base({ serviceKey: "" }), "no_credentials"));
  it("a token Auth does not know", () => refuse(base({ bearer: USER_JWT }), "invalid_token"));
  it("a lookup that throws", () => refuse(base({ bearer: USER_JWT, lookupUser: async () => { throw new Error("db down"); } }), "lookup_failed"));
  it("an inactive profile", () => refuse(base({ bearer: USER_JWT, lookupUser: async () => ok(["app_manager"], { active: false }) }), "profile_inactive"));
  it("a banned login", () => refuse(base({ bearer: USER_JWT, lookupUser: async () => ok(["app_manager"], { bannedUntil: "2126-01-01T00:00:00Z" }) }), "user_banned"));
  it("an unparseable ban date fails closed", () => refuse(base({ bearer: USER_JWT, lookupUser: async () => ok(["app_manager"], { bannedUntil: "garbage" }) }), "user_banned"));
  for (const role of ["compliance_manager", "placement_agent", "it_department", "home_director", "caregiver", "admin", ""]) {
    it(`primary role "${role}"`, () => refuse(base({ bearer: USER_JWT, lookupUser: async () => ok([role]) }), "role_not_allowed"));
  }
  it("no role row", () => refuse(base({ bearer: USER_JWT, lookupUser: async () => ok([]) }), "role_not_allowed"));
  it("two role rows (ambiguous) even when both are allowed", () => refuse(base({ bearer: USER_JWT, lookupUser: async () => ok(["app_manager", "accounting_manager"]) }), "role_not_allowed"));
  it("a cron_token-style field gives no way in (this gate has no sweep path)", async () => {
    const d = await decideCollectionsReminderCaller({ ...base(), ...( { bodyToken: "x", sweepToken: "x", blanketSweep: true } as any) });
    expect(d).toEqual({ ok: false, reason: "no_credentials" });
  });
  it("every refusal shares one public body", () => expect(NOT_ALLOWED_BODY).toEqual({ ok: false, error: "not allowed", code: "not_allowed" }));
});

describe("the role list", () => {
  it("is exactly the five, and is the same list send-invoices allows", () => {
    expect([...COLLECTIONS_REMINDER_ROLES].sort()).toEqual([...ALLOWED].sort());
    expect([...COLLECTIONS_REMINDER_ROLES].sort()).toEqual([...INVOICE_SEND_ROLES].sort());
  });
  it("never includes compliance_manager", () => {
    expect((COLLECTIONS_REMINDER_ROLES as readonly string[]).includes("compliance_manager")).toBe(false);
    expect(primaryRoleAllowed(["compliance_manager"])).toBe(false);
  });
  it("is the app's billing-write list minus compliance_manager", () => {
    expect([...COLLECTIONS_REMINDER_ROLES].sort()).toEqual(BILLING_WRITE_ROLES.filter((r: string) => r !== "compliance_manager" && r !== "placement_agent" /* in the write list since 2026-12-28 for activation; never sends reminders */).sort());
  });
});

describe("the handler wires the gate in front of everything", () => {
  const src = readFileSync(resolve(__dirname, "../../send-collections-reminders/index.ts"), "utf8");
  it("calls the gate before the stuck-claim scan, any select, and the send-invoices call", () => {
    const gate = src.indexOf("decideCollectionsReminderCaller(");
    expect(gate).toBeGreaterThan(0);
    for (const later of ['.from("collections_reminder_log")', '.from("collections_cadence")', "/functions/v1/send-invoices", "raiseOpenBillingAlert("]) {
      expect(src.indexOf(later)).toBeGreaterThan(gate);
    }
  });
  it("refuses with 401 and no longer trusts a service_role claim", () => {
    expect(src).toContain("json(NOT_ALLOWED_BODY, 401)");
    expect(src).not.toContain("unverifiedJwtRole");
  });
  it("keeps dry_run defaulting to true and gates force_real on the gate result", () => {
    expect(src).toContain('const dryRun    = (body as any).dry_run !== false;');
    expect(src).toContain("gate.ok === true && (body as any).force_real === true");
  });
});
