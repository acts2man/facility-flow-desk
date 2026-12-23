// The caller gate on the REAL send-collections-reminders handler (FakeDb behind supabase-js; Resend, the PDF renderer and
// Stripe are stubbed by the shared harness, so nothing here can send mail or reach a live function).
//
// PROVEN WHEN: with an eligible, due invoice in the database, a request from the anon key, from no credential, from the
// forged unsigned service_role token, from the vault-style service_role JWT, or from an inactive / banned / wrong-role
// login (compliance_manager included) gets HTTP 401 and reaches NOTHING: no database read, no log row, no stuck-claim
// alert, no call to send-invoices, no email. Callers that pass: the function's own service key, and a signed-in login in
// each of the five allowed roles (with the exact request bodies the Collections worklist screen sends).
//
// force_real is forwarded to send-invoices only for a caller that passed the gate, and only as the caller asked.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { makeHarness, invoice, Harness, SVC } from "../../_shared/__tests__/helpers/edgeHarness.ts";

vi.mock("https://esm.sh/@supabase/supabase-js@2.45.0", () => ({
  createClient: () => (globalThis as any).__fakeSupa,
}));

const b64u = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (p: Record<string, unknown>) => `${b64u({ alg: "HS256", typ: "JWT" })}.${b64u(p)}.c2ln`;
const ANON_JWT = jwt({ iss: "supabase", ref: "ntkmjjfjlipdqxkykrtw", role: "anon", exp: 4102444800 });
const VAULT_JWT = jwt({ iss: "supabase", ref: "ntkmjjfjlipdqxkykrtw", role: "service_role", exp: 4102444800 });
const FORGED = `${b64u({ alg: "none", typ: "JWT" })}.${b64u({ role: "service_role", ref: "ntkmjjfjlipdqxkykrtw" })}.`;
const TEST_ANON = "sb_publishable_test-anon-key-not-a-jwt"; // deliberately NOT jwt-shaped: only the byte-equal check can catch it
const ALLOWED = ["executive_director", "app_manager", "office_manager", "accounting_manager", "resident_services_coordinator"];
const WORK_DATE = "2026-11-11"; // invoice due 2026-11-18 = 7 days out

type Seat = { token: string; id: string; email: string; active?: boolean; roles: string[]; bannedUntil?: string | null };
const seat = (name: string, roles: string[], over: Partial<Seat> = {}): Seat =>
  ({ token: jwt({ sub: name, role: "authenticated", n: name }), id: `id-${name}`, email: `${name}@example.test`, active: true, roles, ...over });

let h: Harness;
let fetchCalls: { url: string; body: any }[] = [];

function installSeats(seats: Seat[]) {
  h.db.tables.user_profile = seats.map((s) => ({ id: s.id, email: s.email, is_active: s.active !== false }));
  h.db.tables.functional_assignment = seats.flatMap((s) => s.roles.map((r) => ({ user_email: s.email, assigned_role: r })));
  h.db.auth.getUser = async (t?: string) => {
    const s = seats.find((x) => x.token === t);
    return s ? { data: { user: { id: s.id, email: s.email, banned_until: s.bannedUntil ?? null } }, error: null }
             : { data: { user: null }, error: { message: "bad jwt" } } as any;
  };
}
function defineAnonKey() {
  const env = (globalThis as any).Deno.env;
  const orig = env.get;
  env.get = (k: string) => (k === "SUPABASE_ANON_KEY" ? TEST_ANON : orig(k));
}
const call = async (headers: Record<string, string>, body: unknown) => {
  const res = await h.collections(new Request("http://edge/send-collections-reminders", {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
  }));
  return { status: res.status, body: await res.json() };
};
const sendInvoicesCalls = () => fetchCalls.filter((c) => c.url.includes("/functions/v1/send-invoices"));
const writes = () => h.db.log.filter((e: any) => e.op === "update" || e.op === "insert");
// The gate itself looks a signed-in caller up (profile + role rows). Anything else read is business data.
const GATE_TABLES = ["user_profile", "functional_assignment"];
const reads = () => h.db.log.filter((e: any) => e.op === "select" && !GATE_TABLES.includes(e.table));
const warned = () => ((console.warn as any).mock.calls as unknown[][]).map((c) => String(c[0]));

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  h = await makeHarness(() => import("../../send-invoices/index.ts"), () => import("../index.ts"));
  defineAnonKey();
  h.db.tables.accounting_invoice = [invoice({ due_date: "2026-11-18", delivery_status: "sent" })];
  installSeats([]);
  fetchCalls = [];
  const inner = (globalThis as any).fetch;
  vi.stubGlobal("fetch", (url: string, init: any) => {
    let body: any = null;
    try { body = init?.body ? JSON.parse(init.body) : null; } catch (_) { body = null; }
    fetchCalls.push({ url: String(url), body });
    return inner(url, init);
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

// The exact bodies WorklistBatchRow.jsx sends (callFunction → supabase.functions.invoke("send-collections-reminders")).
const SCREEN_DRY = { work_date: WORK_DATE, dry_run: true, trigger: "manual" };
const SCREEN_SEND = { work_date: WORK_DATE, dry_run: false, trigger: "manual" };
const ATTACK = { work_date: WORK_DATE, dry_run: false, force_real: true, trigger: "manual" };

describe("refused: nothing is read, logged, alerted, forwarded or emailed", () => {
  const refuse = async (headers: Record<string, string>, body: unknown = ATTACK) => {
    const r = await call(headers, body);
    expect(r.status).toBe(401);
    expect(r.body).toEqual({ ok: false, error: "not allowed", code: "not_allowed" });
    expect(reads()).toEqual([]);                  // not even the cadence or the stuck-claim scan
    expect(writes()).toEqual([]);
    expect(h.db.tables.collections_reminder_log).toEqual([]);
    expect(h.db.tables.system_alert).toEqual([]);
    expect(sendInvoicesCalls()).toEqual([]);      // force_real never forwarded
    expect(h.resendCalls).toHaveLength(0);
    expect(h.renderCalls).toHaveLength(0);
  };

  it("the anon key (byte-equal, not JWT-shaped) asking for a real forced send", async () => {
    await refuse({ Authorization: `Bearer ${TEST_ANON}` });
  });
  it("the anon key as an anon-role JWT asking for a real forced send", async () => {
    await refuse({ Authorization: `Bearer ${ANON_JWT}` });
  });
  it("the anon key asking for a dry run (a dry run also reads invoices and writes log rows)", async () => {
    await refuse({ Authorization: `Bearer ${ANON_JWT}` }, SCREEN_DRY);
  });
  it("no credential at all", async () => { await refuse({}); });
  it("the apikey header alone is not a credential", async () => { await refuse({ apikey: TEST_ANON }); });
  it("the forged unsigned alg:none token claiming service_role", async () => {
    await refuse({ Authorization: `Bearer ${FORGED}` });
    expect(warned().some((w) => w.includes("invalid_token"))).toBe(true);
  });
  it("a service_role-claiming JWT that is not the function's own key (the vault style)", async () => {
    await refuse({ Authorization: `Bearer ${VAULT_JWT}` });
  });
  it("a token Auth does not know", async () => {
    await refuse({ Authorization: `Bearer ${jwt({ sub: "ghost", role: "authenticated" })}` });
  });
  it("a login whose profile is inactive", async () => {
    const s = seat("inactive", ["accounting_manager"], { active: false }); installSeats([s]);
    await refuse({ Authorization: `Bearer ${s.token}` });
  });
  it("a login with no profile row", async () => {
    const s = seat("ghostprofile", ["app_manager"]); installSeats([s]); h.db.tables.user_profile = [];
    await refuse({ Authorization: `Bearer ${s.token}` });
  });
  it("a banned login", async () => {
    const s = seat("banned", ["app_manager"], { bannedUntil: "2126-01-01T00:00:00Z" }); installSeats([s]);
    await refuse({ Authorization: `Bearer ${s.token}` });
  });
  for (const role of ["compliance_manager", "placement_agent", "it_department", "home_director", "caregiver"]) {
    it(`a login whose primary role is ${role}`, async () => {
      const s = seat(role, [role]); installSeats([s]);
      await refuse({ Authorization: `Bearer ${s.token}` });
    });
  }
  it("a login with no functional role", async () => {
    const s = seat("norole", []); installSeats([s]);
    await refuse({ Authorization: `Bearer ${s.token}` });
  });
  it("a login with two role rows (ambiguous), even when one is allowed", async () => {
    const s = seat("two", ["accounting_manager", "compliance_manager"]); installSeats([s]);
    await refuse({ Authorization: `Bearer ${s.token}` });
  });
  it("a refused caller who sends max_per_run, work_date and trigger auto gets the same 401", async () => {
    await refuse({ Authorization: `Bearer ${ANON_JWT}` }, { ...ATTACK, trigger: "auto", max_per_run: 10 });
  });
});

describe("accepted callers", () => {
  for (const role of ALLOWED) {
    it(`${role}: the screen's dry run is answered 200 with a preview and sends nothing`, async () => {
      const s = seat(role, [role]); installSeats([s]);
      const r = await call({ Authorization: `Bearer ${s.token}` }, SCREEN_DRY);
      expect(r.status).toBe(200);
      expect(r.body.ok).toBe(true);
      expect(r.body.dry_run).toBe(true);
      expect(r.body.candidates).toBe(1);
      expect(sendInvoicesCalls()).toEqual([]);
      expect(h.resendCalls).toHaveLength(0);
      // the dry-run log row records WHO asked (the login's email), not "unknown"
      expect(h.db.tables.collections_reminder_log[0]).toMatchObject({ dry_run: true, status: "would_send", fired_by: s.email });
    });
    it(`${role}: the screen's real send passes the gate and runs (send-invoices is called once, force_real not set)`, async () => {
      const s = seat(role, [role]); installSeats([s]);
      const r = await call({ Authorization: `Bearer ${s.token}` }, SCREEN_SEND);
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ ok: true, dry_run: false, sent: 1, failed: 0 });
      expect(sendInvoicesCalls()).toHaveLength(1);
      expect(sendInvoicesCalls()[0].body.force_real).toBe(false);
      expect(h.db.tables.collections_reminder_log[0]).toMatchObject({ dry_run: false, fired_by: s.email, trigger: "manual" });
    });
  }

  it("force_real is forwarded to send-invoices only when an accepted caller asked for it", async () => {
    const s = seat("fr", ["accounting_manager"]); installSeats([s]);
    const r = await call({ Authorization: `Bearer ${s.token}` }, ATTACK);
    expect(r.status).toBe(200);
    expect(sendInvoicesCalls()).toHaveLength(1);
    expect(sendInvoicesCalls()[0].body.force_real).toBe(true);
  });

  it("the function's own service key is accepted, labelled system_cron, and the dry-run default holds", async () => {
    const r = await call({ Authorization: `Bearer ${SVC}` }, { work_date: WORK_DATE });
    expect(r.status).toBe(200);
    expect(r.body.dry_run).toBe(true);                // dry_run still defaults to true
    expect(sendInvoicesCalls()).toEqual([]);
    expect(h.db.tables.collections_reminder_log[0]).toMatchObject({ dry_run: true, fired_by: "system_cron" });
  });

  it("the service key can still run a real send (the cron path, once job 33 sends this key)", async () => {
    const r = await call({ Authorization: `Bearer ${SVC}` }, { work_date: WORK_DATE, dry_run: false, trigger: "auto" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, sent: 1 });
    expect(sendInvoicesCalls()).toHaveLength(1);
  });

  it("cron job 33's request (vault JWT + body cron_token) is accepted as system_cron when the token matches CRON_TOKEN", async () => {
    const env = (globalThis as any).Deno.env; const orig = env.get;
    env.get = (k: string) => (k === "CRON_TOKEN" ? "job33-token" : orig(k));
    try {
      const r = await call({ Authorization: `Bearer ${VAULT_JWT}` }, { work_date: WORK_DATE, cron_token: "job33-token" });
      expect(r.status).toBe(200);
      expect(h.db.tables.collections_reminder_log[0]).toMatchObject({ dry_run: true, fired_by: "system_cron" });
      const bad = await call({ Authorization: `Bearer ${VAULT_JWT}` }, { work_date: WORK_DATE, cron_token: "nope" });
      expect(bad.status).toBe(401);
    } finally { env.get = orig; }
  });

  it("OPTIONS preflight is unchanged (answered before the gate, no data touched)", async () => {
    const res = await h.collections(new Request("http://edge/x", { method: "OPTIONS" }));
    expect(res.status).toBe(200);
    expect(reads()).toEqual([]);
  });
});
