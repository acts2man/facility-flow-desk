// Who may make send-invoices send: every accept and every refuse, without a network.
// Stubs only. Nothing here sends mail, calls a live function, or runs a sweep (the pure decision cannot).
//
// THE THREE PATHS KEPT (Leadership, 2026-11-30): (1) the sweep cron_token, on a blanket-sweep request only;
// (2) a Bearer equal to the function's own service key; (3) a signed-in login in one of the five allowed roles.
// NOT KEPT: any acceptance on the strength of an unverified JWT claim (the old service_role-claim path), and the
// `apikey` header. compliance_manager is NOT an allowed role.
import { describe, it, expect, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import * as real from "../invoiceSendAuth";
import type { CallerCheck, CallerInput } from "../invoiceSendAuth";
import { cleanupMutants, writeMutant, type Mutation } from "./helpers/mutate";
import { BILLING_WRITE_ROLES } from "../../../../src/lib/permissions.js";

const ANON = "sb_publishable_anon-key-value", SERVICE = "service-key-value", SWEEP = "sweep-token-value";
const NOW = Date.parse("2026-11-30T12:00:00Z");

const b64u = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
/** A token SHAPED like a Supabase JWT. The signature is junk on purpose: nothing may be accepted on the claim alone. */
const jwt = (payload: Record<string, unknown>) => `${b64u({ alg: "HS256", typ: "JWT" })}.${b64u(payload)}.c2ln`;
const VAULT_JWT = jwt({ iss: "supabase", ref: "ntkmjjfjlipdqxkykrtw", role: "service_role", iat: 1, exp: 4102444800 });
const ANON_JWT = jwt({ iss: "supabase", ref: "ntkmjjfjlipdqxkykrtw", role: "anon", iat: 1, exp: 4102444800 });
const USER_JWT = jwt({ iss: "https://x.supabase.co/auth/v1", sub: "u1", role: "authenticated", aud: "authenticated" });
/** The forged token from the review: unsigned (alg none, empty signature) and claiming service_role. */
const FORGED = `${b64u({ alg: "none", typ: "JWT" })}.${b64u({ role: "service_role", ref: "ntkmjjfjlipdqxkykrtw" })}.`;

const ALLOWED = ["executive_director", "app_manager", "office_manager", "accounting_manager", "resident_services_coordinator"];
const ok = (roles: string[], over: Partial<CallerCheck> = {}): CallerCheck => ({ active: true, bannedUntil: null, roles, ...over });
// The worst case for the claim checks: Auth "accepts" ANY token as an allowed, active login.
const lookupAny = async () => ok(["accounting_manager"]);

const base = (over: Partial<CallerInput> = {}): CallerInput => ({
  bearer: "", bodyToken: undefined, blanketSweep: false, anonKey: ANON, serviceKey: SERVICE, sweepToken: SWEEP,
  lookupUser: async () => null, nowMs: NOW, ...over,
});

type Mod = Pick<typeof real, "decideInvoiceSendCaller">;
type Case = { name: string; input: CallerInput; want: { ok: true; via: string } | { ok: false; reason: string } };

// One list of cases, run against the real module AND against every mutant.
const CASES: Case[] = [
  // ── (2) the function's own service key (how send-collections-reminders calls it) ──
  { name: "2: service key as Bearer", input: base({ bearer: SERVICE }), want: { ok: true, via: "service_key" } },
  { name: "2: a different Bearer is not the service key", input: base({ bearer: "not-the-key" }), want: { ok: false, reason: "invalid_token" } },
  // ── (1) the sweep token, on a blanket-sweep request ──
  { name: "1: sweep token on a blanket-sweep request", input: base({ bodyToken: SWEEP, blanketSweep: true }), want: { ok: true, via: "sweep_token" } },
  { name: "1: sweep token beside the vault JWT (what cron job 16 sends)", input: base({ bearer: VAULT_JWT, bodyToken: SWEEP, blanketSweep: true }), want: { ok: true, via: "sweep_token" } },
  { name: "1: the sweep token does NOT open a request that names an invoice (a leaked token cannot force-send one)", input: base({ bearer: VAULT_JWT, bodyToken: SWEEP, blanketSweep: false }), want: { ok: false, reason: "invalid_token" } },
  { name: "1: ... and with no bearer it is no credential at all", input: base({ bodyToken: SWEEP, blanketSweep: false }), want: { ok: false, reason: "no_credentials" } },
  { name: "1: a wrong sweep token on a blanket sweep", input: base({ bodyToken: "nope", blanketSweep: true }), want: { ok: false, reason: "no_credentials" } },
  { name: "1: an UNSET sweep secret accepts nothing (empty body token)", input: base({ sweepToken: "", bodyToken: "", blanketSweep: true }), want: { ok: false, reason: "no_credentials" } },
  { name: "1: a non-string body token is ignored", input: base({ bodyToken: 12345, blanketSweep: true }), want: { ok: false, reason: "no_credentials" } },
  // ── refused: nothing is ever accepted on an unverified claim ──
  { name: "x: the vault service_role JWT ALONE (no sweep token) is refused", input: base({ bearer: VAULT_JWT }), want: { ok: false, reason: "invalid_token" } },
  { name: "x: a service_role-claim JWT that is not the service key is refused even if Auth would accept any token", input: base({ bearer: VAULT_JWT, lookupUser: lookupAny }), want: { ok: false, reason: "invalid_token" } },
  { name: "x: the unsigned alg:none token claiming service_role is refused", input: base({ bearer: FORGED }), want: { ok: false, reason: "invalid_token" } },
  { name: "x: ... even if Auth would accept any token", input: base({ bearer: FORGED, lookupUser: lookupAny }), want: { ok: false, reason: "invalid_token" } },
  { name: "x: ... and with a wrong sweep token beside it", input: base({ bearer: FORGED, bodyToken: "nope", blanketSweep: true }), want: { ok: false, reason: "invalid_token" } },
  { name: "x: no credential at all", input: base(), want: { ok: false, reason: "no_credentials" } },
  { name: "x: the anon key (byte-equal), even if Auth would accept any token", input: base({ bearer: ANON, lookupUser: lookupAny }), want: { ok: false, reason: "anon_key" } },
  { name: "x: an anon-shaped JWT (role=anon) that is not the env anon key, even if Auth would accept it", input: base({ bearer: ANON_JWT, lookupUser: lookupAny }), want: { ok: false, reason: "anon_key" } },
  { name: "x: a token Auth does not know", input: base({ bearer: USER_JWT }), want: { ok: false, reason: "invalid_token" } },
  { name: "x: Auth lookup throws", input: base({ bearer: USER_JWT, lookupUser: async () => { throw new Error("down"); } }), want: { ok: false, reason: "lookup_failed" } },
  // ── (3) signed-in logins ──
  ...ALLOWED.map((r): Case => (
    { name: `3: allowed role ${r}`, input: base({ bearer: USER_JWT, lookupUser: async () => ok([r]) }), want: { ok: true, via: "signed_in_user" } })),
  { name: "3: compliance_manager is REFUSED (not an allowed role)", input: base({ bearer: USER_JWT, lookupUser: async () => ok(["compliance_manager"]) }), want: { ok: false, reason: "role_not_allowed" } },
  ...["placement_agent", "it_department", "home_director", "care_home_director", "home_admin", "caregiver", "care_home_staff", "care_home_admin"].map((r): Case => (
    { name: `3: refused role ${r}`, input: base({ bearer: USER_JWT, lookupUser: async () => ok([r]) }), want: { ok: false, reason: "role_not_allowed" } })),
  { name: "3: no role row at all (platform admin only)", input: base({ bearer: USER_JWT, lookupUser: async () => ok([]) }), want: { ok: false, reason: "role_not_allowed" } },
  { name: "3: two role rows is ambiguous, refused even when one is allowed", input: base({ bearer: USER_JWT, lookupUser: async () => ok(["accounting_manager", "placement_agent"]) }), want: { ok: false, reason: "role_not_allowed" } },
  { name: "3: compliance_manager beside an allowed role is still ambiguous, refused", input: base({ bearer: USER_JWT, lookupUser: async () => ok(["compliance_manager", "app_manager"]) }), want: { ok: false, reason: "role_not_allowed" } },
  { name: "3: inactive profile", input: base({ bearer: USER_JWT, lookupUser: async () => ok(["app_manager"], { active: false }) }), want: { ok: false, reason: "profile_inactive" } },
  { name: "3: banned until the future", input: base({ bearer: USER_JWT, lookupUser: async () => ok(["app_manager"], { bannedUntil: "2126-01-01T00:00:00Z" }) }), want: { ok: false, reason: "user_banned" } },
  { name: "3: an unparseable ban date is treated as banned", input: base({ bearer: USER_JWT, lookupUser: async () => ok(["app_manager"], { bannedUntil: "garbage" }) }), want: { ok: false, reason: "user_banned" } },
  { name: "3: a ban that already ended does not block", input: base({ bearer: USER_JWT, lookupUser: async () => ok(["app_manager"], { bannedUntil: "2026-01-01T00:00:00Z" }) }), want: { ok: true, via: "signed_in_user" } },
  { name: "3: role text is trimmed and lower-cased", input: base({ bearer: USER_JWT, lookupUser: async () => ok([" Accounting_Manager "]) }), want: { ok: true, via: "signed_in_user" } },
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

describe("the seat list: five roles, compliance_manager is not one of them", () => {
  it("is exactly the five approved primary roles", () => {
    expect([...real.INVOICE_SEND_ROLES].sort()).toEqual([...ALLOWED].sort());
  });
  it("is the app's billing-write list MINUS compliance_manager (drift in permissions.js fails here)", () => {
    expect([...real.INVOICE_SEND_ROLES].sort()).toEqual([...BILLING_WRITE_ROLES].filter((r: string) => r !== "compliance_manager" && r !== "placement_agent" /* in the write list since 2026-12-28 for activation; never sends invoices */).sort());
  });
  it("never includes compliance_manager, placement_agent or it_department", () => {
    for (const r of ["compliance_manager", "placement_agent", "it_department"]) {
      expect(real.INVOICE_SEND_ROLES as readonly string[]).not.toContain(r);
    }
  });
});

describe("nothing is accepted on a JWT claim: a service_role-shaped JWT and an anon-shaped JWT", () => {
  it("a service_role-shaped JWT is REFUSED (it is not the service key and Auth does not know it)", async () => {
    expect(await real.decideInvoiceSendCaller(base({ bearer: VAULT_JWT }))).toEqual({ ok: false, reason: "invalid_token" });
  });
  it("an anon-shaped JWT is refused even when Auth would accept it", async () => {
    expect(await real.decideInvoiceSendCaller(base({ bearer: ANON_JWT, lookupUser: lookupAny }))).toEqual({ ok: false, reason: "anon_key" });
  });
  it("a token with no readable payload goes to the login check and is refused when Auth does not know it", async () => {
    for (const t of ["not.a.jwt", "a.b", "eyJ.@@@.sig", jwt({ role: 5 }), jwt({})]) {
      expect(await real.decideInvoiceSendCaller(base({ bearer: t }))).toEqual({ ok: false, reason: "invalid_token" });
    }
  });
  it("a user token (role=authenticated) goes to the login + role check", async () => {
    expect(await real.decideInvoiceSendCaller(base({ bearer: USER_JWT, lookupUser: async () => ok(["placement_agent"]) })))
      .toEqual({ ok: false, reason: "role_not_allowed" });
  });
});

describe("what counts as a blanket-sweep request (the only shape the sweep token opens)", () => {
  const T: [string, unknown, boolean][] = [
    ["empty body", {}, true],
    ["only cron_token (what job 16 sends)", { cron_token: "x" }, true],
    ["a named invoice", { invoice_id: "00000000-0000-0000-0000-000000000000" }, false],
    ["a list of invoices (even an empty list)", { invoice_ids: [] }, false],
    ["force_real", { force_real: true }, false],
    ["force_real false does not name anything", { force_real: false }, true],
    ["an empty-string invoice_id names nothing (same as the handler)", { invoice_id: "" }, true],
    ["a null invoice_id names nothing", { invoice_id: null }, true],
    ["a non-array invoice_ids names nothing", { invoice_ids: "abc" }, true],
    ["a reminder flag alone", { reminder: true }, true],
    ["null body", null, true],
    ["not an object", "x", true],
  ];
  for (const [name, body, want] of T) it(name, () => { expect(real.isBlanketSweepRequest(body)).toBe(want); });

  it("mirrors the handler: index.ts still computes the shape with exactly these four lines (a change there must change the helper)", () => {
    const src = readFileSync(resolve(__dirname, "../../send-invoices/index.ts"), "utf8");
    for (const line of [
      "const forceReal = (body as any).force_real === true;",
      "const singleId = (body as any).invoice_id ?? null;",
      "const idList = Array.isArray((body as any).invoice_ids) ? (body as any).invoice_ids : null;",
      "const isBlanketSweep = !forceReal && !singleId && !idList;",
    ]) expect(src, `index.ts no longer contains: ${line}`).toContain(line);
  });
  it("the handler wires the gate: Bearer only, the sweep secret, the body token and the blanket shape; no apikey", () => {
    const src = readFileSync(resolve(__dirname, "../../send-invoices/index.ts"), "utf8");
    for (const line of [
      'bearer: bearerToken(req.headers.get("Authorization")),',
      "bodyToken: (body as any)?.cron_token,",
      "blanketSweep: isBlanketSweepRequest(body),",
      "serviceKey: SVC,",
      'sweepToken: Deno.env.get("INVOICE_SWEEP_CRON_TOKEN") ?? "",',
    ]) expect(src, `gate wiring changed: ${line}`).toContain(line);
    expect(src).not.toMatch(/apikey:\s*\(req\.headers/);
  });
});

// ── Break each guard and prove the cases above catch it ───────────────────────────────────────────────────
const SRC = resolve(__dirname, "../invoiceSendAuth.ts");
const MUTANTS: { name: string; mutation: Mutation[]; caught: string }[] = [
  { name: "ADD compliance_manager to the seat list (the break-it test for the role)", caught: "3: compliance_manager is REFUSED (not an allowed role)",
    mutation: [[`  "resident_services_coordinator",\n] as const;`, `  "resident_services_coordinator",\n  "compliance_manager",\n] as const;`]] },
  { name: "accept a service_role claim again (the old path b)", caught: "x: a service_role-claim JWT that is not the service key is refused even if Auth would accept any token",
    mutation: [[`  if (claim === "service_role") return { ok: false, reason: "invalid_token" };\n`, `  if (claim === "service_role") return { ok: true, via: "signed_in_user" };\n`]] },
  { name: "drop the service_role-claim refusal (relies on Auth alone)", caught: "x: ... even if Auth would accept any token",
    mutation: [[`  if (claim === "service_role") return { ok: false, reason: "invalid_token" };\n`, ``]] },
  { name: "drop the anon claim refusal", caught: "x: an anon-shaped JWT (role=anon) that is not the env anon key, even if Auth would accept it",
    mutation: [[`  if (claim === "anon") return { ok: false, reason: "anon_key" };\n`, ``]] },
  { name: "drop the anon byte-equal refusal", caught: "x: the anon key (byte-equal), even if Auth would accept any token",
    mutation: [[`  if (i.anonKey && safeEqual(bearer, i.anonKey)) return { ok: false, reason: "anon_key" };\n`, ``]] },
  { name: "drop the role check", caught: "3: refused role placement_agent",
    mutation: [[`  if (!primaryRoleAllowed(user.roles)) return { ok: false, reason: "role_not_allowed" };\n`, ``]] },
  { name: "treat several role rows as fine", caught: "3: two role rows is ambiguous, refused even when one is allowed",
    mutation: [[`roles.length !== 1`, `roles.length < 1`]] },
  { name: "add placement_agent to the seat list", caught: "3: refused role placement_agent",
    mutation: [[`  "resident_services_coordinator",\n] as const;`, `  "resident_services_coordinator",\n  "placement_agent",\n] as const;`]] },
  { name: "drop the inactive-profile check", caught: "3: inactive profile",
    mutation: [[`  if (!user.active) return { ok: false, reason: "profile_inactive" };\n`, ``]] },
  { name: "drop the banned check", caught: "3: banned until the future",
    mutation: [[`    if (Number.isNaN(until) || until > (i.nowMs ?? Date.now())) return { ok: false, reason: "user_banned" };\n`, ``]] },
  { name: "treat a failed Auth lookup as allowed", caught: "x: Auth lookup throws",
    mutation: [[`    return { ok: false, reason: "lookup_failed" };`, `    return { ok: true, via: "signed_in_user" };`]] },
  { name: "drop the sweep-token accept (would break cron job 16's token)", caught: "1: sweep token on a blanket-sweep request",
    mutation: [[`    return { ok: true, via: "sweep_token" };`, `    return { ok: false, reason: "no_credentials" };`]] },
  { name: "let the sweep token open a request that names an invoice", caught: "1: the sweep token does NOT open a request that names an invoice (a leaked token cannot force-send one)",
    mutation: [[`if (i.blanketSweep && i.sweepToken &&`, `if (i.sweepToken &&`]] },
  { name: "let an unset sweep secret match an empty token", caught: "1: an UNSET sweep secret accepts nothing (empty body token)",
    mutation: [[`i.sweepToken && typeof i.bodyToken === "string" && i.bodyToken && safeEqual`, `typeof i.bodyToken === "string" && safeEqual`]] },
  { name: "drop the service-key accept (would break send-collections-reminders)", caught: "2: service key as Bearer",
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
