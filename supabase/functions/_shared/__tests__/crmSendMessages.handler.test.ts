// The REAL crm-send-messages handler, driven against a fake Supabase and a stubbed Resend.
// Pins: the caller check enforces when the secret is unset; the sandbox bypass is decided by the server, not the request.
// Values below are made up. Nothing here reads a secret or reaches a network.
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

const SERVICE = "unit-service-key", ANON = "unit-anon-key", CRON = "unit-cron-token";
const ACTIVE_EMAILS = ["staff@example.org", "lead1@example.org", "lead2@example.org"];
const INACTIVE_EMAILS = ["gone@example.org"];

let resendBodies: any[] = [];
const fakeClient = () => ({
  auth: {
    getUser: async (jwt: string) =>
      jwt === "user-jwt" ? { data: { user: { id: "u1", banned_until: null } } } : { data: { user: null } },
  },
  from: (table: string) => {
    const filters: Array<[string, unknown]> = [];
    const q: any = {
      select: () => q,
      // Honour the filters the function relies on: the recipient list is built from .eq("is_active", true) and the caller check from
      // .eq("id", ...). A function that drops the is_active filter now gets the INACTIVE rows too (reviewer finding: it used to be ignored).
      eq: (col: string, val: unknown) => { filters.push([col, val]); return q; },
      limit: () => q,
      maybeSingle: async () => ({ data: table === "user_profile" ? { is_active: true } : null }),
      then: (res: any) => res({
        data: table === "user_profile"
          ? [...ACTIVE_EMAILS.map((email) => ({ email, is_active: true })), ...INACTIVE_EMAILS.map((email) => ({ email, is_active: false }))]
              .filter((r) => filters.every(([c, v]) => c !== "is_active" || r.is_active === v))
              .map(({ email }) => ({ email }))
          : [],
        error: null,
      }),
    };
    return q;
  },
});
vi.mock("npm:@supabase/supabase-js@2", () => ({ createClient: () => fakeClient() }));

const env: Record<string, string | undefined> = {};
let handler: (req: Request) => Promise<Response>;

beforeAll(async () => {
  (globalThis as any).Deno = { env: { get: (k: string) => env[k] }, serve: (h: any) => { handler = h; } };
  await import("../../crm-send-messages/index.ts");
});

beforeEach(() => {
  resendBodies = [];
  for (const k of Object.keys(env)) delete env[k];
  Object.assign(env, {
    SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: SERVICE, SUPABASE_ANON_KEY: ANON,
    RESEND_API_KEY: "re_unit", CRON_TOKEN: CRON,
    SANDBOX_MODE: "true", SANDBOX_REDIRECT_EMAIL: "sandbox@example.org",
  });
  vi.stubGlobal("fetch", async (_u: string, init: any) => {
    resendBodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ id: "msg_1" }), { status: 200 });
  });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

const FROM = "support@sacseniorcarecrm.com";
const call = (body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  handler(new Request("https://x/functions/v1/crm-send-messages", {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
  }));
const user = { Authorization: "Bearer user-jwt", apikey: ANON };
const mail = (over: Record<string, unknown> = {}) => ({
  type: "email", to_email: "staff@example.org", from_email: FROM, subject: "s", text: "t", ...over,
});

describe("the caller check is the default", () => {
  it("CRM_SEND_AUTH_MODE UNSET: an anonymous call is refused (401) and nothing is sent", async () => {
    delete env.CRM_SEND_AUTH_MODE;
    const r = await call(mail());
    expect(r.status).toBe(401);
    expect(resendBodies).toHaveLength(0);
  });
  it("the anon key is refused", async () => {
    const r = await call(mail(), { Authorization: `Bearer ${ANON}`, apikey: ANON });
    expect(r.status).toBe(401);
    expect(resendBodies).toHaveLength(0);
  });
  it("a typo in the secret still enforces", async () => {
    env.CRM_SEND_AUTH_MODE = "enforced-ish";
    expect((await call(mail())).status).toBe(401);
  });
  it("only the exact word log lets an anonymous call through (break-glass)", async () => {
    env.CRM_SEND_AUTH_MODE = "log";
    expect((await call(mail())).status).toBe(200);
    expect(resendBodies).toHaveLength(1);
  });
  it("a signed-in user, the service key and the scheduler token are accepted", async () => {
    expect((await (await call(mail(), user)).json()).ok).toBe(true);
    expect((await (await call(mail(), { Authorization: `Bearer ${SERVICE}` })).json()).ok).toBe(true);
    expect((await (await call(mail({ cron_token: CRON }))).json()).ok).toBe(true);
    expect(resendBodies).toHaveLength(3);
  });
});

describe("the sandbox bypass is the server's decision", () => {
  it("with no request for it, an internal mail is redirected to the sandbox address", async () => {
    const j = await (await call(mail(), user)).json();
    expect(j.sandbox).toBe(true);
    expect(resendBodies[0].to).toEqual(["sandbox@example.org"]);
  });
  it("the request flag from a browser login does NOTHING (the old hole)", async () => {
    const j = await (await call(mail({ bypass_sandbox: true, to_email: "outsider@example.com" }), user)).json();
    expect(j.sandbox).toBe(true);
    expect(j.bypass_sandbox).toBe(false);
    expect(j.bypass_denied).toBe("client_flag_ignored");
    expect(resendBodies[0].to).toEqual(["sandbox@example.org"]);
  });
  it("task_alert from the internal sender to an active login is delivered for real", async () => {
    const j = await (await call(mail({ purpose: "task_alert" }), user)).json();
    expect(j.sandbox).toBe(false);
    expect(j.bypass_sandbox).toBe(true);
    expect(resendBodies[0].to).toEqual(["staff@example.org"]);
    expect(resendBodies[0].subject).toBe("s");
  });
  it("a DEACTIVATED login's address never bypasses: task_alert and the service key's legacy flag both fall back to the sandbox", async () => {
    const j1 = await (await call(mail({ purpose: "task_alert", to_email: "gone@example.org" }), user)).json();
    expect(j1.sandbox).toBe(true);
    expect(resendBodies[0].to).toEqual(["sandbox@example.org"]);
    const j2 = await (await call(mail({ bypass_sandbox: true, to_email: "gone@example.org" }), { Authorization: `Bearer ${SERVICE}` })).json();
    expect(j2.sandbox).toBe(true);
    expect(resendBodies[1].to).toEqual(["sandbox@example.org"]);
  });
  it("attendance_alert to two active logins in one message", async () => {
    await call(mail({ purpose: "attendance_alert", to_email: "lead1@example.org, lead2@example.org" }), user);
    expect(resendBodies[0].to).toEqual(["lead1@example.org", "lead2@example.org"]);
  });
  it("a purpose to an OUTSIDE address is sandboxed, not sent", async () => {
    const j = await (await call(mail({ purpose: "task_alert", to_email: "outsider@example.com" }), user)).json();
    expect(j.sandbox).toBe(true);
    expect(j.bypass_denied).toBe("recipient_not_internal");
    expect(resendBodies[0].to).toEqual(["sandbox@example.org"]);
  });
  it("a purpose with another sender, or with a cc, is sandboxed", async () => {
    expect((await (await call(mail({ purpose: "task_alert", from_email: "billing@sacseniorcarecrm.com" }), user)).json()).sandbox).toBe(true);
    expect((await (await call(mail({ purpose: "task_alert", cc: "lead1@example.org" }), user)).json()).sandbox).toBe(true);
  });
  it("the service key's legacy flag still works for the sweep (hand-deployed), to an active login only", async () => {
    const h = { Authorization: `Bearer ${SERVICE}` };
    expect((await (await call(mail({ bypass_sandbox: true }), h)).json()).sandbox).toBe(false);
    expect((await (await call(mail({ bypass_sandbox: true, to_email: "outsider@example.com" }), h)).json()).sandbox).toBe(true);
  });
  it("in log mode a REFUSED caller never gets a bypass", async () => {
    env.CRM_SEND_AUTH_MODE = "log";
    const j = await (await call(mail({ purpose: "task_alert", bypass_sandbox: true }))).json();
    expect(j.sandbox).toBe(true);
    expect(j.bypass_denied).toBe("caller_not_authenticated");
  });
  it("sandbox on with no redirect address configured still refuses to send", async () => {
    env.SANDBOX_REDIRECT_EMAIL = "";
    const j = await (await call(mail(), user)).json();
    expect(j.error).toBe("sandbox_on_but_no_redirect_email_configured");
    expect(resendBodies).toHaveLength(0);
  });
});
