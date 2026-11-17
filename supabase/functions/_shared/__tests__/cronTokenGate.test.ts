// Who may use the scheduler (cron) path of the three timesheet functions, asserted without a deploy:
// the real index.ts of each function driven against a fake Supabase.
//
// The token is the CRON_TOKEN function secret and nothing else. The values below are made up.
//
//   correct token                    → past the gate (never 401, never "server misconfigured")
//   wrong / missing / non-string     → 401, and no table is read
//   secret UNSET + empty/missing     → never authorised. This is the `undefined === undefined` trap: an unset
//                                      secret must not turn "no token" into "valid token".

import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

const CRON = "unit-test-cron-secret-0000000000000000";
const WRONG = "unit-test-wrong-secret-111111111111111";

// Every table read / RPC the handler attempts. A refused request must make none: building a client object is not a read.
let queries = 0;
// Any chain of query-builder calls resolves to an empty result, so a request that gets PAST the gate finishes quietly.
const chain: any = new Proxy(function () {}, {
  get: (_t, p) => (p === "then" ? (res: any) => res({ data: [], error: null, count: 0 }) : chain),
  apply: () => chain,
});
const fakeClient = () => ({
  from: () => { queries++; return chain; },
  rpc: () => { queries++; return chain; },
  auth: { getUser: async () => { queries++; return { data: { user: null }, error: { message: "no" } }; } },
});
vi.mock("npm:@supabase/supabase-js@2", () => ({ createClient: () => fakeClient() }));

const env: Record<string, string | undefined> = {
  SUPABASE_URL: "https://x.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-unit-test",
  SUPABASE_ANON_KEY: "anon-unit-test",
  RESEND_API_KEY: "re_unit_test",
  CRON_TOKEN: CRON,
};
const handlers: Record<string, (req: Request) => Promise<Response>> = {};
let current = "";

beforeAll(async () => {
  (globalThis as any).Deno = {
    env: { get: (k: string) => env[k] },
    serve: (h: any) => { handlers[current] = h; },
  };
  for (const slug of ["issue-timesheet-links", "send-timesheet-reminders", "send-period-recaps"]) {
    current = slug;
    await import(`../../${slug}/index.ts`);
  }
});
beforeEach(() => { queries = 0; env.CRON_TOKEN = CRON; });

const call = (slug: string, body: unknown) =>
  handlers[slug](new Request(`https://x/functions/v1/${slug}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));

// The minimal valid request body per function (dry_run so nothing is sent even if a gate were open).
const base: Record<string, Record<string, unknown>> = {
  "issue-timesheet-links": { dry_run: true },
  "send-timesheet-reminders": { dry_run: true },
  "send-period-recaps": { action: "drain" },
};

for (const slug of Object.keys(base)) {
  describe(`${slug}: cron token gate`, () => {
    it("the correct secret gets past the gate", async () => {
      const res = await call(slug, { ...base[slug], cron_token: CRON });
      const j = await res.json().catch(() => ({}));
      expect(res.status, JSON.stringify(j).slice(0, 200)).not.toBe(401);
      expect(j.error).not.toBe("unauthorized");
      expect(j.error).not.toBe("server_misconfigured_no_cron_token");
    });

    it.each([
      ["wrong token", { cron_token: WRONG }],
      ["no token", {}],
      ["empty token", { cron_token: "" }],
      ["null token", { cron_token: null }],
      ["numeric token", { cron_token: 12345 }],
      ["array token", { cron_token: [CRON] }],
      ["object token", { cron_token: { v: CRON } }],
    ])("%s → refused (401) and nothing is read", async (_n, extra) => {
      const res = await call(slug, { ...base[slug], ...(extra as object) });
      expect(res.status).toBe(401);
      expect(queries).toBe(0);
    });

    it.each([
      ["no token", {}],
      ["empty token", { cron_token: "" }],
      ["null token", { cron_token: null }],
    ])("secret UNSET + %s → never authorised (no undefined === undefined)", async (_n, extra) => {
      delete env.CRON_TOKEN;
      const res = await call(slug, { ...base[slug], ...(extra as object) });
      const j = await res.json().catch(() => ({}));
      expect([401, 500]).toContain(res.status);
      expect(j.ok).not.toBe(true);
      expect(queries).toBe(0);
    });

    it("secret UNSET + the old/any token → refused too", async () => {
      delete env.CRON_TOKEN;
      const res = await call(slug, { ...base[slug], cron_token: CRON });
      expect([401, 500]).toContain(res.status);
      expect(queries).toBe(0);
    });
  });
}

// The two functions that answer 500 (not 401) when the secret is missing say so explicitly, so an operator can tell
// "secret not set" from "wrong token" in the logs without the token ever being printed.
describe("a missing secret is distinguishable from a wrong token", () => {
  it.each(["send-timesheet-reminders", "send-period-recaps"])("%s → 500 server_misconfigured_no_cron_token", async (slug) => {
    delete env.CRON_TOKEN;
    const res = await call(slug, { ...base[slug], cron_token: "anything" });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false, error: "server_misconfigured_no_cron_token" });
  });
});
