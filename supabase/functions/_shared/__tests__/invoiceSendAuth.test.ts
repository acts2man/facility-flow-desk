// Who may make send-invoices send: every accept and every refuse, without a network.
// Stubs only. Nothing here sends mail or calls a live function.
import { describe, it, expect, afterAll } from "vitest";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import * as real from "../invoiceSendAuth";
import type { CallerCheck, CallerInput } from "../invoiceSendAuth";
import { cleanupMutants, writeMutant, type Mutation } from "./helpers/mutate";
import { BILLING_WRITE_ROLES } from "../../../../src/lib/permissions.js";

const ANON = "sb_publishable_anon-key-value", SERVICE = "service-key-value", SWEEP = "sweep-token-value";
const NOW = Date.parse("2026-11-29T12:00:00Z");

const b64u = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
/** A token SHAPED like a Supabase JWT. The signature is junk on purpose: the gate reads the claim only. */
const jwt = (payload: Record<string, unknown>) => `${b64u({ alg: "HS256", typ: "JWT" })}.${b64u(payload)}.c2ln`;
const VAULT_JWT = jwt({ iss: "supabase", ref: "ntkmjjfjlipdqxkykrtw", role: "service_role", iat: 1, exp: 4102444800 });
const ANON_JWT = jwt({ iss: "supabase", ref: "ntkmjjfjlipdqxkykrtw", role: "anon", iat: 1, exp: 4102444800 });
const USER_JWT = jwt({ iss: "https://x.supabase.co/auth/v1", sub: "u1", role: "authenticated", aud: "authenticated" });

const ok = (roles: string[], over: Partial<CallerCheck> = {}): CallerCheck => ({ active: true, bannedUntil: null, roles, ...over });
// The worst case for the claim checks: Auth "accepts" ANY token as an allowed, active login.
const lookupAny = async () => ok(["accounting_manager"]);

const base = (over: Partial<CallerInput> = {}): CallerInput => ({
  bearer: "", bodyToken: undefined, anonKey: ANON, serviceKey: SERVICE, sweepToken: SWEEP,
  lookupUser: async () => null, nowMs: NOW, ...over,
});

type Mod = Pick<typeof real, "decideInvoiceSendCaller">;
type Case = { name: string; input: CallerInput; want: { ok: true; via: string } | { ok: false; reason: string } };

// One list of cases, run against the real module AND against every mutant.
const CASES: Case[] = [
  // ── (c) the function's own service key (send-collections-reminders) ──
  { name: "c: service key as Bearer", input: base({ bearer: SERVICE }), want: { ok: true, via: "service_key" } },
  { name: "c: service key in apikey only", input: base({ apikey: SERVICE }), want: { ok: true, via: "service_key" } },
  { name: "c: a wrong apikey is not accepted", input: base({ apikey: "not-the-key" }), want: { ok: false, reason: "no_credentials" } },
  { name: "c: apikey is never accepted as a credential unless it IS the service key", input: base({ apikey: VAULT_JWT }), want: { ok: false, reason: "no_credentials" } },
  // ── (a) the sweep token ──
  { name: "a: sweep token in the body", input: base({ bodyToken: SWEEP }), want: { ok: true, via: "sweep_token" } },
  { name: "a: sweep token beside the vault JWT (what cron job 16 sends)", input: base({ bearer: VAULT_JWT, bodyToken: SWEEP }), want: { ok: true, via: "sweep_token" } },
  { name: "a: a wrong sweep token with nothing else", input: base({ bodyToken: "nope" }), want: { ok: false, reason: "no_credentials" } },
  { name: "a: an UNSET sweep secret accepts nothing (empty body token)", input: base({ sweepToken: "", bodyToken: "" }), want: { ok: false, reason: "no_credentials" } },
  { name: "a: a non-string body token is ignored", input: base({ bodyToken: 12345 }), want: { ok: false, reason: "no_credentials" } },
  // ── (b) the vault service_role JWT (cron job 16), by role claim ──
  { name: "b: service_role JWT that is NOT byte-equal to the env key", input: base({ bearer: VAULT_JWT }), want: { ok: true, via: "service_role_jwt" } },
  { name: "b: service_role JWT only in apikey is not enough", input: base({ apikey: VAULT_JWT }), want: { ok: false, reason: "no_credentials" } },
  // ── refused: anon, nothing, strangers ──
  { name: "x: no credential at all", input: base(), want: { ok: false, reason: "no_credentials" } },
  { name: "x: the anon key (byte-equal), even if Auth would accept any token", input: base({ bearer: ANON, lookupUser: lookupAny }), want: { ok: false, reason: "anon_key" } },
  { name: "x: an anon-shaped JWT (role=anon) that is not the env anon key, even if Auth would accept it", input: base({ bearer: ANON_JWT, lookupUser: lookupAny }), want: { ok: false, reason: "anon_key" } },
  { name: "x: a token Auth does not know", input: base({ bearer: USER_JWT }), want: { ok: false, reason: "invalid_token" } },
  { name: "x: Auth lookup throws", input: base({ bearer: USER_JWT, lookupUser: async () => { throw new Error("down"); } }), want: { ok: false, reason: "lookup_failed" } },
  // ── (d) signed-in logins ──
  ...["executive_director", "app_manager", "office_manager", "compliance_manager", "accounting_manager", "resident_services_coordinator"].map((r): Case => (
    { name: `d: allowed role ${r}`, input: base({ bearer: USER_JWT, lookupUser: async () => ok([r]) }), want: { ok: true, via: "signed_in_user" } })),
  ...["placement_agent", "it_department", "home_director", "care_home_director", "home_admin", "caregiver", "care_home_staff", "care_home_admin"].map((r): Case => (
    { name: `d: refused role ${r}`, input: base({ bearer: USER_JWT, lookupUser: async () => ok([r]) }), want: { ok: false, reason: "role_not_allowed" } })),
  { name: "d: no role row at all (platform admin only)", input: base({ bearer: USER_JWT, lookupUser: async () => ok([]) }), want: { ok: false, reason: "role_not_allowed" } },
  { name: "d: two role rows is ambiguous, refused even when one is allowed", input: base({ bearer: USER_JWT, lookupUser: async () => ok(["accounting_manager", "placement_agent"]) }), want: { ok: false, reason: "role_not_allowed" } },
  { name: "d: inactive profile", input: base({ bearer: USER_JWT, lookupUser: async () => ok(["app_manager"], { active: false }) }), want: { ok: false, reason: "profile_inactive" } },
  { name: "d: banned until the future", input: base({ bearer: USER_JWT, lookupUser: async () => ok(["app_manager"], { bannedUntil: "2126-01-01T00:00:00Z" }) }), want: { ok: false, reason: "user_banned" } },
  { name: "d: an unparseable ban date is treated as banned", input: base({ bearer: USER_JWT, lookupUser: async () => ok(["app_manager"], { bannedUntil: "garbage" }) }), want: { ok: false, reason: "user_banned" } },
  { name: "d: a ban that already ended does not block", input: base({ bearer: USER_JWT, lookupUser: async () => ok(["app_manager"], { bannedUntil: "2026-01-01T00:00:00Z" }) }), want: { ok: true, via: "signed_in_user" } },
  { name: "d: role text is trimmed and lower-cased", input: base({ bearer: USER_JWT, lookupUser: async () => ok([" Accounting_Manager "]) }), want: { ok: true, via: "signed_in_user" } },
];

async function failures(mod: Mod): Promise<string[]> {
  const bad: string[] = [];
  for (const c of CASES) {
    let got: unknown;
    try { got = await mod.decideInvoiceSendCaller(c.input); } catch (e) { got = { threw: String(e) }; }
    if (JSON.stringify(got) !== JSON.stringify(c.want)) bad.push(c.name);
  }
  return bad;
}

describe("accepted and refused callers (the real module)", () => {
  for (const c of CASES) {
    it(c.name, async () => { expect(await real.decideInvoiceSendCaller(c.input)).toEqual(c.want); });
  }
});

describe("the seat list is the owner-approved list and matches the app's billing-write list", () => {
  it("is exactly the six approved primary roles", () => {
    expect([...real.INVOICE_SEND_ROLES].sort()).toEqual([
      "accounting_manager", "app_manager", "compliance_manager", "executive_director", "office_manager", "resident_services_coordinator",
    ]);
  });
  it("equals BILLING_WRITE_ROLES in src/lib/permissions.js (drift fails here)", () => {
    expect([...real.INVOICE_SEND_ROLES].sort()).toEqual([...BILLING_WRITE_ROLES].sort());
  });
  it("never includes placement_agent or it_department", () => {
    expect(real.INVOICE_SEND_ROLES as readonly string[]).not.toContain("placement_agent");
    expect(real.INVOICE_SEND_ROLES as readonly string[]).not.toContain("it_department");
  });
});

describe("claim parsing: a service_role-shaped JWT and an anon-shaped JWT", () => {
  it("service_role-shaped JWT is accepted by claim", async () => {
    expect(await real.decideInvoiceSendCaller(base({ bearer: VAULT_JWT }))).toEqual({ ok: true, via: "service_role_jwt" });
  });
  it("anon-shaped JWT is refused by claim", async () => {
    expect((await real.decideInvoiceSendCaller(base({ bearer: ANON_JWT, lookupUser: lookupAny }))).ok).toBe(false);
  });
  it("a token with no readable payload is not a service_role token", async () => {
    for (const t of ["not.a.jwt", "a.b", "eyJ.@@@.sig", jwt({ role: 5 }), jwt({})]) {
      const d = await real.decideInvoiceSendCaller(base({ bearer: t }));
      expect(d).toEqual({ ok: false, reason: "invalid_token" });
    }
  });
  it("a user token (role=authenticated) goes to the login + role check, not the service path", async () => {
    expect(await real.decideInvoiceSendCaller(base({ bearer: USER_JWT, lookupUser: async () => ok(["placement_agent"]) })))
      .toEqual({ ok: false, reason: "role_not_allowed" });
  });
});

// ── Break each guard and prove the cases above catch it ───────────────────────────────────────────────────
const SRC = resolve(__dirname, "../invoiceSendAuth.ts");
const MUTANTS: { name: string; mutation: Mutation[]; caught: string }[] = [
  { name: "drop the service_role claim accept (would break the scheduled sweep)", caught: "b: service_role JWT that is NOT byte-equal to the env key",
    mutation: [[`  if (claim === "service_role") return { ok: true, via: "service_role_jwt" };\n`, ``]] },
  { name: "drop the anon claim refusal", caught: "x: an anon-shaped JWT (role=anon) that is not the env anon key, even if Auth would accept it",
    mutation: [[`  if (claim === "anon") return { ok: false, reason: "anon_key" };\n`, ``]] },
  { name: "drop the anon byte-equal refusal", caught: "x: the anon key (byte-equal), even if Auth would accept any token",
    mutation: [[`  if (i.anonKey && safeEqual(bearer, i.anonKey)) return { ok: false, reason: "anon_key" };\n`, ``]] },
  { name: "drop the role check", caught: "d: refused role placement_agent",
    mutation: [[`  if (!primaryRoleAllowed(user.roles)) return { ok: false, reason: "role_not_allowed" };\n`, ``]] },
  { name: "treat several role rows as fine", caught: "d: two role rows is ambiguous, refused even when one is allowed",
    mutation: [[`roles.length !== 1`, `roles.length < 1`]] },
  { name: "add placement_agent to the seat list", caught: "d: refused role placement_agent",
    mutation: [[`  "resident_services_coordinator",\n] as const;`, `  "resident_services_coordinator",\n  "placement_agent",\n] as const;`]] },
  { name: "drop the inactive-profile check", caught: "d: inactive profile",
    mutation: [[`  if (!user.active) return { ok: false, reason: "profile_inactive" };\n`, ``]] },
  { name: "drop the banned check", caught: "d: banned until the future",
    mutation: [[`    if (Number.isNaN(until) || until > (i.nowMs ?? Date.now())) return { ok: false, reason: "user_banned" };\n`, ``]] },
  { name: "treat a failed Auth lookup as allowed", caught: "x: Auth lookup throws",
    mutation: [[`    return { ok: false, reason: "lookup_failed" };`, `    return { ok: true, via: "signed_in_user" };`]] },
  { name: "drop the sweep-token accept (would break cron job 16's token)", caught: "a: sweep token in the body",
    mutation: [[`    return { ok: true, via: "sweep_token" };`, `    return { ok: false, reason: "no_credentials" };`]] },
  { name: "let an unset sweep secret match an empty token", caught: "a: an UNSET sweep secret accepts nothing (empty body token)",
    mutation: [[`i.sweepToken && typeof i.bodyToken === "string" && i.bodyToken && safeEqual`, `typeof i.bodyToken === "string" && safeEqual`]] },
  { name: "accept any apikey header", caught: "c: a wrong apikey is not accepted",
    mutation: [[`(apikey && safeEqual(apikey, i.serviceKey))`, `(apikey)`]] },
  { name: "drop the service-key accept (would break send-collections-reminders)", caught: "c: service key as Bearer",
    mutation: [[`    return { ok: true, via: "service_key" };`, `    return { ok: false, reason: "no_credentials" };`]] },
];

describe("break each guard: the cases above catch it", () => {
  afterAll(cleanupMutants);
  it("the unmutated module passes every case", async () => { expect(await failures(real)).toEqual([]); });
  for (const m of MUTANTS) {
    it(m.name, async () => {
      const file = writeMutant(SRC, m.mutation, m.name);
      const mod = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as Mod;
      const bad = await failures(mod);
      expect(bad, `mutant "${m.name}" was NOT caught`).toContain(m.caught);
    });
  }
});
