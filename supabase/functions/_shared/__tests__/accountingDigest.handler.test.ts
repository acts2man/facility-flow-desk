// The real send-accounting-exceptions-digest/index.ts against a fake Supabase and a fake Resend. Addresses and tokens are made up.
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

const CRON = "unit-test-cron-secret-0000000000000000";
const PROD = "digest@example.test";
const SBX = "sandbox@example.test";

let appConfig: string | null = "on";
let writes: string[] = [];
let rpcs: string[] = [];
let leadershipRoles: any[] = [];
let userEmail: string | null = "someone@example.test";
let rows: any[] = [{ exception_type: "x", severity: "high", detail: "d", amount: 1, link: "/a", status: "open", first_seen_at: "2026-01-01" }];

function builder(table: string) {
  const b: any = {
    select: () => b, eq: () => b, ilike: () => b, or: () => b, neq: () => b, order: () => b,
    insert: () => { writes.push(`${table}:insert`); return b; },
    update: () => { writes.push(`${table}:update`); return b; },
    upsert: () => { writes.push(`${table}:upsert`); return b; },
    delete: () => { writes.push(`${table}:delete`); return b; },
    maybeSingle: async () => ({ data: table === "app_config" && appConfig !== null ? { value: appConfig } : null, error: null }),
    then: (res: any) => res({
      data: table === "accounting_exception" ? rows : table === "functional_assignment" ? leadershipRoles : [], error: null,
    }),
  };
  return b;
}
vi.mock("npm:@supabase/supabase-js@2", () => ({
  createClient: () => ({
    from: (t: string) => builder(t),
    rpc: async (n: string) => { rpcs.push(n); return { data: n.endsWith("persist") ? 3 : [1, 2, 3], error: null }; },
    auth: { getUser: async () => ({ data: { user: userEmail ? { email: userEmail } : null }, error: null }) },
  }),
}));

const env: Record<string, string | undefined> = {};
let handler: (req: Request) => Promise<Response>;
let sent: any[] = [];
beforeAll(async () => {
  (globalThis as any).Deno = { env: { get: (k: string) => env[k] }, serve: (h: any) => { handler = h; } };
  (globalThis as any).fetch = vi.fn(async (_u: string, init: any) => { sent.push(JSON.parse(init.body)); return new Response(JSON.stringify({ id: "re_1" }), { status: 200 }); });
  await import("../../send-accounting-exceptions-digest/index.ts");
});
beforeEach(() => {
  Object.assign(env, { SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-unit-test", RESEND_API_KEY: "re_unit",
    CRON_TOKEN: CRON, ACCOUNTING_EXCEPTIONS_DIGEST_TO: PROD, SANDBOX_REDIRECT_EMAIL: SBX });
  delete env.TIMESHEET_CRON_TOKEN;
  appConfig = "on"; writes = []; rpcs = []; sent = []; leadershipRoles = []; userEmail = "someone@example.test";
});
const call = (body: unknown, headers: Record<string, string> = {}) =>
  handler(new Request("https://x/f", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) }));
const cron = (extra: Record<string, unknown> = {}) => call({ mode: "scheduled", cron_token: CRON, ...extra });

describe("routing", () => {
  it("sandbox armed: goes only to the sandbox redirect, subject tagged, production recipient absent", async () => {
    const r = await cron(); const j: any = await r.json();
    expect(r.status).toBe(200); expect(j.sent).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toEqual([SBX]);
    expect(sent[0].subject.startsWith("[SANDBOX] ")).toBe(true);
    expect(JSON.stringify(sent[0])).not.toContain(PROD);
  });
  it("force_real:true does NOT switch the sandbox off (the old caller-controlled override)", async () => {
    for (const v of [true, "true", 1, {}]) {
      sent = [];
      const r = await cron({ force_real: v }); const j: any = await r.json();
      expect(sent[0].to).toEqual([SBX]);
      expect(JSON.stringify(sent[0])).not.toContain(PROD);
      expect(j.force_real_ignored).toBe(true);
    }
  });
  it("sandbox off: goes only to the production recipient, no sandbox tag", async () => {
    appConfig = "off";
    await cron();
    expect(sent[0].to).toEqual([PROD]);
    expect(sent[0].subject.startsWith("[SANDBOX]")).toBe(false);
    expect(JSON.stringify(sent[0])).not.toContain(SBX);
  });
  it("the response masks addresses", async () => {
    const j: any = await (await cron()).json();
    expect(j.to).toEqual(["s***@example.test"]);
    expect(JSON.stringify(j)).not.toContain(SBX);
  });
  it("sandbox armed and no sandbox redirect: 503, nothing scanned, nothing sent, and the production address is NOT used instead", async () => {
    delete env.SANDBOX_REDIRECT_EMAIL;
    const r = await cron();
    expect(r.status).toBe(503); expect((await r.json() as any).error).toBe("sandbox_redirect_not_configured");
    expect(rpcs).toEqual([]); expect(sent).toEqual([]);
  });
  it("sandbox off and no production recipient: 503, nothing scanned, nothing sent, the sandbox address is NOT used instead", async () => {
    appConfig = "off"; delete env.ACCOUNTING_EXCEPTIONS_DIGEST_TO;
    const r = await cron();
    expect(r.status).toBe(503); expect((await r.json() as any).error).toBe("recipient_not_configured");
    expect(rpcs).toEqual([]); expect(sent).toEqual([]);
  });
  it("an invalid configured address fails closed", async () => {
    env.SANDBOX_REDIRECT_EMAIL = "a@example.test\nBcc: b@example.test";
    expect((await cron()).status).toBe(503); expect(sent).toEqual([]);
  });
  it("dry run with nothing configured: reports the routing problem, uses the read-only scan, sends and writes nothing", async () => {
    delete env.SANDBOX_REDIRECT_EMAIL;
    const r = await cron({ dry_run: true }); const j: any = await r.json();
    expect(r.status).toBe(200); expect(j.routing).toMatchObject({ ok: false, error: "sandbox_redirect_not_configured" });
    expect(rpcs).toEqual(["accounting_exceptions_scan"]); expect(sent).toEqual([]);
  });
  it("never writes app_config", async () => {
    await cron(); await cron({ force_real: true }); appConfig = "off"; await cron();
    expect(writes.filter((w) => w.startsWith("app_config"))).toEqual([]);
  });
  it("zero open items sends nothing", async () => {
    rows = [];
    const j: any = await (await cron()).json();
    expect(j.sent).toBe(false); expect(sent).toEqual([]);
    rows = [{ exception_type: "x", severity: "high", detail: "d", amount: 1, link: "/a", status: "open", first_seen_at: "2026-01-01" }];
  });
});

describe("auth", () => {
  it("a wrong, missing or non-string scheduler token is refused before anything runs", async () => {
    for (const t of ["unit-test-wrong-secret-111111111111111", "", undefined, null, 0, true, {}, [CRON]]) {
      rpcs = [];
      const r = await call({ mode: "scheduled", ...(t === undefined ? {} : { cron_token: t }) });
      expect(r.status).toBe(401); expect(rpcs).toEqual([]);
    }
  });
  it("an unset scheduler secret never authorises", async () => {
    delete env.CRON_TOKEN;
    expect((await cron()).status).toBe(401);
    expect((await call({ mode: "scheduled", cron_token: "" })).status).toBe(401);
  });
  it("a signed-in user without a leadership role is 403; the service key as a bearer is 401", async () => {
    expect((await call({ mode: "manual" }, { Authorization: "Bearer user-jwt" })).status).toBe(403);
    expect((await call({ mode: "manual" }, { Authorization: "Bearer service-role-unit-test" })).status).toBe(401);
    expect(rpcs).toEqual([]);
  });
  it("a leadership user may run manual mode but not scheduled mode", async () => {
    leadershipRoles = [{ assigned_role: "executive_director", additional_roles: [] }];
    expect((await call({ mode: "manual", dry_run: true }, { Authorization: "Bearer user-jwt" })).status).toBe(200);
    expect((await call({ mode: "scheduled" }, { Authorization: "Bearer user-jwt" })).status).toBe(401);
  });
  it("a leadership user cannot use force_real either", async () => {
    leadershipRoles = [{ assigned_role: "executive_director", additional_roles: [] }];
    await call({ mode: "manual", force_real: true }, { Authorization: "Bearer user-jwt" });
    expect(sent[0].to).toEqual([SBX]);
  });
});

import { readFileSync } from "node:fs";
describe("source pins", () => {
  const src = readFileSync("supabase/functions/send-accounting-exceptions-digest/index.ts", "utf8");
  it("compares the scheduler token with cronTokenMatches, never === / !==", () => {
    expect(src).toContain("cronTokenMatches(");
    expect(src).not.toMatch(/cron_token\s*[!=]==/);
    expect(src).not.toMatch(/[!=]==\s*CRON_TOKEN/);
  });
});
