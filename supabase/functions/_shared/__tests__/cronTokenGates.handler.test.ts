// The real index.ts of the scheduler-token functions, driven with a fake Supabase: right token passes the gate, anything else
// is refused (401) and reads nothing, an unset secret never authorises. Tokens below are made up.
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

const CRON = "unit-test-cron-secret-0000000000000000";
let queries = 0;
const chain: any = new Proxy(function () {}, {
  get: (_t, p) => (p === "then" ? (res: any) => res({ data: [], error: null, count: 0 }) : chain),
  apply: () => chain,
});
const fakeClient = () => ({
  from: () => { queries++; return chain; },
  rpc: () => { queries++; return chain; },
  functions: { invoke: async () => { queries++; return { data: {}, error: null }; } },
  auth: { getUser: async () => { queries++; return { data: { user: null }, error: { message: "no" } }; } },
});
vi.mock("npm:@supabase/supabase-js@2", () => ({ createClient: () => fakeClient() }));

const env: Record<string, string | undefined> = {
  SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-unit-test", SUPABASE_ANON_KEY: "anon-unit-test",
  RESEND_API_KEY: "re_unit_test", CRON_TOKEN: CRON,
};
const handlers: Record<string, (req: Request) => Promise<Response>> = {};
let current = "";
const SLUGS = ["send-alert-task-emails", "send-timesheet-reminders", "send-period-recaps", "task-reminder-sweep", "deactivate-paid-payment-links"];

beforeAll(async () => {
  (globalThis as any).Deno = { env: { get: (k: string) => env[k] }, serve: (h: any) => { handlers[current] = h; } };
  for (const slug of SLUGS) { current = slug; await import(`../../${slug}/index.ts`); }
});
beforeEach(() => { queries = 0; env.CRON_TOKEN = CRON; });

const call = (slug: string, body: unknown) =>
  handlers[slug](new Request(`https://x/functions/v1/${slug}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
// dry_run everywhere so a request that gets PAST the gate sends and writes nothing.
const base: Record<string, Record<string, unknown>> = {
  "send-alert-task-emails": { dry_run: true },
  "send-timesheet-reminders": { dry_run: true },
  "send-period-recaps": { action: "drain" },
  "task-reminder-sweep": { dry_run: true },
  "deactivate-paid-payment-links": { dry_run: true },
};

for (const slug of SLUGS) {
  describe(slug, () => {
    it("the right token gets past the gate", async () => {
      const r = await call(slug, { ...base[slug], cron_token: CRON });
      const j: any = await r.clone().json().catch(() => ({}));
      expect(r.status).not.toBe(401);
      expect(j?.error).not.toBe("unauthorized");
      expect(j?.error).not.toBe("server_misconfigured_no_cron_token");
    });
    it("a wrong, missing, empty or non-string token is 401 and reads nothing", async () => {
      for (const t of ["unit-test-wrong-secret-111111111111111", CRON.slice(0, -1), CRON + "x", "", undefined, null, 0, 1, true, {}, [CRON], [], { a: CRON }]) {
        queries = 0;
        const r = await call(slug, { ...base[slug], ...(t === undefined ? {} : { cron_token: t }) });
        expect(r.status, JSON.stringify(t)).toBe(401);
        expect(queries).toBe(0);
      }
    });
    it("an unset secret never authorises: it fails closed whatever the request carries", async () => {
      env.CRON_TOKEN = undefined;
      for (const t of [undefined, null, "", "anything", CRON]) {
        queries = 0;
        const r = await call(slug, { ...base[slug], ...(t === undefined ? {} : { cron_token: t }) });
        expect([401, 500]).toContain(r.status);
        expect(queries).toBe(0);
      }
    });
    it("an empty-string secret never authorises an empty token", async () => {
      env.CRON_TOKEN = "";
      const r = await call(slug, { ...base[slug], cron_token: "" });
      expect([401, 500]).toContain(r.status);
      expect(queries).toBe(0);
    });
  });
}
