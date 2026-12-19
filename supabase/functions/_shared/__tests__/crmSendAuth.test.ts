// Who may make crm-send-messages send an email: every accept and every refuse, without a network.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { bearerToken, decideCrmSendAuth, safeEqual, type AuthInput, type UserCheck } from "../crmSendAuth";

const ANON = "anon-key-value", SERVICE = "service-key-value", CRON = "scheduler-token-value";
const base = (over: Partial<AuthInput> = {}): AuthInput => ({
  bearer: "", bodyToken: undefined, anonKey: ANON, serviceKey: SERVICE, cronToken: CRON,
  lookupUser: async () => null, nowMs: Date.parse("2026-11-26T12:00:00Z"), ...over,
});
const user = (u: UserCheck | null) => async () => u;

describe("accepted callers", () => {
  it("the service key as a Bearer token", async () => {
    expect(await decideCrmSendAuth(base({ bearer: SERVICE }))).toEqual({ ok: true, via: "service_key" });
  });
  it("the scheduler token in the body (the database callers send no Authorization header)", async () => {
    expect(await decideCrmSendAuth(base({ bodyToken: CRON }))).toEqual({ ok: true, via: "scheduler_token" });
  });
  it("a signed-in user with an active, unbanned profile", async () => {
    const d = await decideCrmSendAuth(base({ bearer: "user-jwt", lookupUser: user({ active: true, bannedUntil: null }) }));
    expect(d).toEqual({ ok: true, via: "signed_in_user" });
  });
  it("a ban that has already ended does not block", async () => {
    const d = await decideCrmSendAuth(base({ bearer: "user-jwt", lookupUser: user({ active: true, bannedUntil: "2026-11-01T00:00:00Z" }) }));
    expect(d.ok).toBe(true);
  });
});

describe("the service key in the apikey header (supabase-js sends new-style sb_secret keys there and sends no Authorization)", () => {
  it("is accepted as the service key when it is the only credential", async () => {
    expect(await decideCrmSendAuth(base({ apikey: SERVICE }))).toEqual({ ok: true, via: "service_key" });
  });
  it("is accepted even beside an Authorization header that is not the service key", async () => {
    expect(await decideCrmSendAuth(base({ bearer: "something-else", apikey: SERVICE }))).toEqual({ ok: true, via: "service_key" });
  });
  it("a wrong apikey is not accepted", async () => {
    expect(await decideCrmSendAuth(base({ apikey: "not-the-key" }))).toEqual({ ok: false, reason: "no_credentials" });
  });
  it("the anon key in apikey is never accepted as a credential", async () => {
    expect(await decideCrmSendAuth(base({ apikey: ANON }))).toEqual({ ok: false, reason: "no_credentials" });
  });
  it("a browser call (user token as Authorization, anon key as apikey) still takes the signed-in path", async () => {
    const d = await decideCrmSendAuth(base({ bearer: "user-jwt", apikey: ANON, lookupUser: user({ active: true, bannedUntil: null }) }));
    expect(d).toEqual({ ok: true, via: "signed_in_user" });
  });
  it("a browser call from a deactivated profile is still refused", async () => {
    const d = await decideCrmSendAuth(base({ bearer: "user-jwt", apikey: ANON, lookupUser: user({ active: false, bannedUntil: null }) }));
    expect(d).toEqual({ ok: false, reason: "profile_inactive" });
  });
  it("an unset service key accepts nothing, even an empty or missing apikey", async () => {
    expect((await decideCrmSendAuth(base({ serviceKey: "", apikey: "" }))).ok).toBe(false);
    expect((await decideCrmSendAuth(base({ serviceKey: "", apikey: undefined }))).ok).toBe(false);
    expect((await decideCrmSendAuth(base({ serviceKey: "", bearer: "", apikey: "" }))).ok).toBe(false);
  });
  it("the scheduler token in the body still works with no headers at all", async () => {
    expect(await decideCrmSendAuth(base({ bodyToken: CRON }))).toEqual({ ok: true, via: "scheduler_token" });
  });
  it("an apikey of a different length than the service key is refused without error", async () => {
    expect((await decideCrmSendAuth(base({ apikey: SERVICE + "x" }))).ok).toBe(false);
  });
});

describe("refused callers", () => {
  it("no credential at all", async () => {
    expect(await decideCrmSendAuth(base())).toEqual({ ok: false, reason: "no_credentials" });
  });
  it("the public (anon) key, which is itself a valid JWT", async () => {
    expect(await decideCrmSendAuth(base({ bearer: ANON, lookupUser: user({ active: true, bannedUntil: null }) }))).toEqual({ ok: false, reason: "anon_key" });
  });
  it("a token Auth does not know", async () => {
    expect(await decideCrmSendAuth(base({ bearer: "garbage" }))).toEqual({ ok: false, reason: "invalid_token" });
  });
  it("a wrong scheduler token", async () => {
    expect(await decideCrmSendAuth(base({ bodyToken: "nope" }))).toEqual({ ok: false, reason: "no_credentials" });
  });
  it("an unset CRON_TOKEN accepts nothing, even an empty or missing body token", async () => {
    expect((await decideCrmSendAuth(base({ cronToken: "", bodyToken: "" }))).ok).toBe(false);
    expect((await decideCrmSendAuth(base({ cronToken: "", bodyToken: undefined }))).ok).toBe(false);
  });
  it("a non-string body token", async () => {
    expect((await decideCrmSendAuth(base({ bodyToken: { a: 1 } as unknown }))).ok).toBe(false);
  });
  it("a deactivated profile with a still-valid token (the leaver-lock window)", async () => {
    expect(await decideCrmSendAuth(base({ bearer: "user-jwt", lookupUser: user({ active: false, bannedUntil: null }) }))).toEqual({ ok: false, reason: "profile_inactive" });
  });
  it("a user with no profile row", async () => {
    expect(await decideCrmSendAuth(base({ bearer: "user-jwt", lookupUser: user({ active: false, bannedUntil: null }) }))).toEqual({ ok: false, reason: "profile_inactive" });
  });
  it("a banned login, including a ban date that cannot be read", async () => {
    expect(await decideCrmSendAuth(base({ bearer: "user-jwt", lookupUser: user({ active: true, bannedUntil: "2126-11-01T00:00:00Z" }) }))).toEqual({ ok: false, reason: "user_banned" });
    expect(await decideCrmSendAuth(base({ bearer: "user-jwt", lookupUser: user({ active: true, bannedUntil: "not a date" }) }))).toEqual({ ok: false, reason: "user_banned" });
  });
  it("a lookup that throws fails closed", async () => {
    const d = await decideCrmSendAuth(base({ bearer: "user-jwt", lookupUser: async () => { throw new Error("boom"); } }));
    expect(d).toEqual({ ok: false, reason: "lookup_failed" });
  });
  it("the service key as a body token or a user token is not special", async () => {
    expect((await decideCrmSendAuth(base({ bodyToken: SERVICE }))).ok).toBe(false);
  });
});

describe("helpers", () => {
  it("safeEqual", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
  it("bearerToken", () => {
    expect(bearerToken("Bearer  xyz ")).toBe("xyz");
    expect(bearerToken("bearer xyz")).toBe("xyz");
    expect(bearerToken(null)).toBe("");
  });
});

describe("the function file", () => {
  const src = readFileSync(new URL("../../crm-send-messages/index.ts", import.meta.url), "utf8");
  it("enforces unless the secret says exactly log (default and unset both ENFORCE)", () => {
    expect(src).toContain('resolveCrmSendAuthMode(Deno.env.get("CRM_SEND_AUTH_MODE"))');
    expect(src).toContain('const AUTH_ENFORCE = AUTH_MODE === "enforce";');
    expect(src).not.toContain('?? "log"');
  });
  it("decides the sandbox bypass on the server (the request flag is never read directly)", () => {
    expect(src).toContain("const BYPASS = bypassDecision.bypass === true;");
    expect(src).not.toContain("p.bypass_sandbox === true");
    expect(src).toContain("const SANDBOX = SANDBOX_ENV && !BYPASS;");
    expect(src).toContain('const SANDBOX_ENV = (Deno.env.get("SANDBOX_MODE") ?? "true").toLowerCase() === "true";');
  });
  it("checks the caller before it reads any send setting or touches Resend", () => {
    expect(src.indexOf("decideCrmSendAuth({")).toBeGreaterThan(src.indexOf("const p = await req.json();"));
    expect(src.indexOf("decideCrmSendAuth({")).toBeLessThan(src.indexOf('const RESEND_KEY'));
    expect(src.indexOf("decideCrmSendAuth({")).toBeLessThan(src.indexOf('fetch("https://api.resend.com/emails"'));
  });
  const authLogStatement = (() => {
    const i = src.indexOf('console.log("CRM_SEND_AUTH"');
    return src.slice(i, src.indexOf("}));", i) + 4);
  })();
  it("never logs a token, key or address in the auth line: only the mode, the decision, and yes/no header presence", () => {
    expect(authLogStatement).toContain("mode:");
    expect(authLogStatement).toContain("...authDecision");
    expect(authLogStatement).not.toMatch(/token|bearer|email|to_email|serviceKey|SB_SERVICE|SB_ANON|cron_token/i);
    // every header in the line is turned into a boolean with !!, never printed
    expect(authLogStatement).toContain('authorization: !!req.headers.get("Authorization")');
    expect(authLogStatement).toContain('apikey: !!req.headers.get("apikey")');
    expect(authLogStatement.match(/req\.headers\.get\(/g)?.length).toBe(2);
  });
  it("reads the apikey header once, only to hand it to the check", () => {
    expect(src).toContain('apikey: (req.headers.get("apikey") ?? "").trim(),');
    const uses = src.match(/req\.headers\.get\("apikey"\)/g) ?? [];
    expect(uses.length).toBe(2); // one for the check, one inside the yes/no log field
  });
  it("removes the scheduler token from the payload after checking it", () => {
    expect(src).toContain("delete p.cron_token");
  });
  it("does not use the Auth admin API (only set-user-lock may); the ban date comes from the login lookup", () => {
    expect(src).not.toMatch(/auth\.admin\./);
    expect(src).toContain("banned_until");
  });
  it("is declared in config.toml with verify_jwt OFF (database callers send no login; this check is the lock)", () => {
    const cfg = readFileSync(new URL("../../../config.toml", import.meta.url), "utf8");
    expect(cfg).toMatch(/\[functions\.crm-send-messages\]\s*\nverify_jwt = false/);
  });
});
