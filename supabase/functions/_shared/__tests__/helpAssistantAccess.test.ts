// The AI Help Desk assistant (ai-help-assistant) must not hand out resident billing data to a caller who is not a
// signed-in, active staff login with a billing role. Pure rules first, then the real handler against a fake Supabase and
// a scripted model: what the signed-out, wrong-role and billing seats each get back, and which client read what.

import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { authorizeCaller, isBillingTool, BILLING_TOOLS, NOT_PERMITTED_RESULT } from "../helpAssistantAccess.ts";

const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const jwt = (payload: Record<string, unknown>) => `${b64({ alg: "HS256", typ: "JWT" })}.${b64(payload)}.sig`;
const ANON = jwt({ role: "anon", iss: "supabase" });
const USER = (sub: string) => jwt({ role: "authenticated", sub });
const SERVICE_KEY = "service-role-key-xxxxxxxxxxxxxxxx";
const subOf = (t: string) => JSON.parse(atob(t.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).sub as string;

describe("authorizeCaller (pure)", () => {
  const profiles: Record<string, any> = { u1: { email: "a@x.com", is_active: true }, u2: { email: "b@x.com", is_active: false }, u3: { email: "troy@reputationguardians.net", is_active: false }, u4: null };
  const run = (header: string | null, userFor: (t: string) => Promise<{ id: string } | null> = async (t) => ({ id: subOf(t) })) =>
    authorizeCaller({ authHeader: header, getUser: userFor, getProfile: async (id) => profiles[id] ?? null });

  it("no header, the anon key, the publishable key and junk are all 401 - and never reach the auth server", async () => {
    const never = async () => { throw new Error("must not be called"); };
    for (const h of [null, "", "Basic abc", `Bearer ${ANON}`, "Bearer sb_publishable_abc123", "Bearer sb_secret_abc", "Bearer not-a-jwt"]) {
      expect(await authorizeCaller({ authHeader: h, getUser: never, getProfile: never }), String(h)).toEqual({ ok: false, status: 401, error: "sign-in required" });
    }
  });
  it("a forged or expired user JWT (auth server says no) is 401", async () => {
    expect(await run(`Bearer ${USER("u1")}`, async () => null)).toMatchObject({ ok: false, status: 401 });
    expect(await run(`Bearer ${USER("u1")}`, async () => { throw new Error("boom"); })).toMatchObject({ ok: false, status: 401 });
  });
  it("an inactive login is 403; Troy is let in as everywhere else; a missing profile is 403", async () => {
    expect(await run(`Bearer ${USER("u2")}`)).toEqual({ ok: false, status: 403, error: "not allowed" });
    expect(await run(`Bearer ${USER("u3")}`, async () => ({ id: "u3" }))).toMatchObject({ ok: true });
    expect(await run(`Bearer ${USER("u4")}`, async () => ({ id: "u4" }))).toMatchObject({ ok: false, status: 403 });
    expect(await authorizeCaller({ authHeader: `Bearer ${USER("u1")}`, getUser: async () => ({ id: "u1" }), getProfile: async () => { throw new Error("x"); } })).toMatchObject({ ok: false, status: 403 });
  });
  it("an active signed-in login passes", async () => {
    expect(await run(`Bearer ${USER("u1")}`)).toEqual({ ok: true, userId: "u1", token: USER("u1") });
  });
  it("exactly the four billing tools are billing tools", () => {
    expect([...BILLING_TOOLS].sort()).toEqual(["diagnose_missing_invoice", "get_account_summary", "get_billing_profiles", "get_invoices"]);
    for (const t of ["find_resident", "get_resident_overview", "navigate_ui", "x", undefined, 5]) expect(isBillingTool(t), String(t)).toBe(false);
  });
});

// ── The real handler ───────────────────────────────────────────────────────────

type Seat = { id: string; email: string; active: boolean; billing: boolean | "error" };
const SEATS: Record<string, Seat> = {
  [USER("u-finance")]: { id: "u-finance", email: "f@x.com", active: true, billing: true },
  [USER("u-cg")]: { id: "u-cg", email: "c@x.com", active: true, billing: false },
  [USER("u-hd")]: { id: "u-hd", email: "h@x.com", active: true, billing: false },
  [USER("u-inactive")]: { id: "u-inactive", email: "i@x.com", active: false, billing: true },
  [USER("u-rpcerr")]: { id: "u-rpcerr", email: "r@x.com", active: true, billing: "error" },
};
const RESIDENT = "11111111-1111-4111-8111-111111111111";
const ROWS: Record<string, any[]> = {
  resident: [{ id: RESIDENT, first_name: "Ann", last_name: "Webb", status: "active", placement_type: "standard", move_in_date: "2026-01-01", discharge_date: null, assigned_facility_id: "f1", llc_id: "LLC-0001" }],
  facility: [{ id: "f1", name: "Home One" }],
  assignment: [{ id: "a1", bed_id: "b1", start_date: "2026-01-01", end_date: null, status: "active" }],
  billing_profile: [{ id: "bp1", payer_alias_id: "pa1", rate_amount: 7777.77, is_primary: true, billing_active: true, recurring_enabled: true, billing_setup_complete: true, hold_services: false, next_invoice_date: "2026-12-01" }],
  payer_alias: [{ id: "pa1", canonical: "private_pay", category: "private", billing_type: "calendar_based" }],
  accounting_invoice: [{ number: "INV-1", date: "2026-11-01", total: 100, balance: 40, amount_paid: 60, status: "open", invoice_type: "monthly", delivery_status: "sent" }],
  ai_knowledge: [], v_active_resident_holds: [],
};
const BILLING_TABLES = ["billing_profile", "payer_alias", "accounting_invoice"];
const log = { reads: [] as { client: string; table: string }[], rpcs: [] as string[], anthropicCalls: 0, toolResults: [] as any[], clients: [] as { key: string; auth: string | null }[] };
let script: { name: string; input: any }[] = [];

function fakeClient(key: string, opts?: any) {
  const auth = opts?.global?.headers?.Authorization ?? null;
  const token = auth ? String(auth).replace(/^Bearer /, "") : null;
  const isService = key === SERVICE_KEY;
  const who = isService ? "service" : "caller";
  log.clients.push({ key, auth });
  return {
    auth: { getUser: async (t: string) => { const s = SEATS[t]; return s ? { data: { user: { id: s.id } }, error: null } : { data: { user: null }, error: { message: "bad jwt" } }; } },
    rpc: async (fn: string) => {
      log.rpcs.push(`${who}:${fn}`);
      const s = SEATS[token ?? ""];
      if (!s || s.billing === "error") return { data: null, error: { message: "rpc failed" } };
      return { data: s.billing, error: null };
    },
    from: (table: string) => {
      log.reads.push({ client: who, table });
      const f: Record<string, unknown> = {};
      const q: any = new Proxy({}, {
        get(_t, p: string) {
          if (p === "eq") return (k: string, v: unknown) => { f[k] = v; return q; };
          if (p === "maybeSingle") return async () => {
            if (table === "user_profile") { const s = Object.values(SEATS).find((x) => x.id === f.id); return { data: s ? { email: s.email, is_active: s.active } : null, error: null }; }
            return { data: (ROWS[table] ?? [])[0] ?? null, error: null };
          };
          if (p === "then") return (res: any, rej: any) => Promise.resolve({ data: ROWS[table] ?? [], error: null }).then(res, rej);
          return () => q;
        },
      });
      return q;
    },
  };
}
vi.mock("https://esm.sh/@supabase/supabase-js@2.45.0", () => ({ createClient: (_u: string, key: string, opts?: any) => fakeClient(key, opts) }));

let handler: (req: Request) => Promise<Response>;
beforeAll(async () => {
  const env: Record<string, string> = { SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY, SUPABASE_ANON_KEY: ANON, ANTHROPIC_API_KEY: "k" };
  (globalThis as any).Deno = { env: { get: (k: string) => env[k] }, serve: (h: any) => { handler = h; } };
  // A scripted model: turn 1 asks for every scripted tool, turn 2 answers with text.
  (globalThis as any).fetch = async (_url: string, init: any) => {
    log.anthropicCalls++;
    const body = JSON.parse(init.body);
    const last = body.messages[body.messages.length - 1];
    if (Array.isArray(last.content) && last.content[0]?.type === "tool_result") {
      for (const r of last.content) log.toolResults.push(JSON.parse(r.content));
      return new Response(JSON.stringify({ stop_reason: "end_turn", content: [{ type: "text", text: "done" }] }), { status: 200 });
    }
    return new Response(JSON.stringify({ stop_reason: "tool_use", content: script.map((s, i) => ({ type: "tool_use", id: `t${i}`, name: s.name, input: s.input })) }), { status: 200 });
  };
  await import("../../ai-help-assistant/index.ts");
});
beforeEach(() => { log.reads.length = 0; log.rpcs.length = 0; log.anthropicCalls = 0; log.toolResults.length = 0; log.clients.length = 0; script = []; });

const call = (token: string | null, body: unknown = { messages: [{ role: "user", content: "hi" }] }) =>
  handler(new Request("https://x/functions/v1/ai-help-assistant", { method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }));
const BILLING_SCRIPT = [
  { name: "get_billing_profiles", input: { resident_id: RESIDENT } }, { name: "get_invoices", input: { resident_id: RESIDENT } },
  { name: "get_account_summary", input: { resident_id: RESIDENT } }, { name: "diagnose_missing_invoice", input: { resident_id: RESIDENT } },
];
const billingReadsBy = (who: string) => log.reads.filter((r) => r.client === who && BILLING_TABLES.includes(r.table));

describe("ai-help-assistant handler: who gets in", () => {
  it("signed out (no header) and anon key only → 401, nothing read, no model call", async () => {
    for (const t of [null, ANON, "sb_publishable_abc"]) {
      const res = await call(t);
      expect(res.status, String(t)).toBe(401);
      expect(await res.json()).toEqual({ success: false, error: "sign-in required" });
    }
    expect(log.reads.filter((r) => r.table !== "user_profile")).toEqual([]);
    expect(log.anthropicCalls).toBe(0);
  });
  it("401 even when the body would have been valid and asks for billing data", async () => {
    script = BILLING_SCRIPT;
    const res = await call(ANON, { messages: [{ role: "user", content: "show Ann Webb's rate" }] });
    expect(res.status).toBe(401);
    expect(billingReadsBy("service")).toEqual([]);
    expect(billingReadsBy("caller")).toEqual([]);
  });
  it("a forged user-shaped JWT the auth server rejects → 401", async () => {
    expect((await call(USER("u-nobody"))).status).toBe(401);
    expect(log.anthropicCalls).toBe(0);
  });
  it("an inactive login → 403, nothing read, no model call", async () => {
    const res = await call(USER("u-inactive"));
    expect(res.status).toBe(403);
    expect(log.anthropicCalls).toBe(0);
  });
});

describe("ai-help-assistant handler: billing data", () => {
  it("a login without a billing role gets 'not_permitted' for all four billing tools and NO billing table is read by anyone", async () => {
    for (const tok of [USER("u-cg"), USER("u-hd")]) {
      log.reads.length = 0; log.toolResults.length = 0;
      script = BILLING_SCRIPT;
      const res = await call(tok);
      expect(res.status).toBe(200);
      expect(log.toolResults).toEqual([NOT_PERMITTED_RESULT, NOT_PERMITTED_RESULT, NOT_PERMITTED_RESULT, NOT_PERMITTED_RESULT]);
      expect(billingReadsBy("service")).toEqual([]);
      expect(billingReadsBy("caller")).toEqual([]);
      expect(JSON.stringify(log.toolResults)).not.toContain("7777");
    }
  });
  it("a billing seat gets the data, read through ITS OWN client - the service role never touches a billing table", async () => {
    script = BILLING_SCRIPT;
    const res = await call(USER("u-finance"));
    expect(res.status).toBe(200);
    const [profiles, inv, summary, diag] = log.toolResults;
    expect(profiles.profiles[0].rate_amount).toBe(7777.77);
    expect(profiles.profiles[0].payer_alias).toBe("private_pay");
    expect(inv.invoices[0].number).toBe("INV-1");
    expect(summary).toEqual({ invoice_count: 1, total_billed: 100, total_paid: 60, outstanding_balance: 40 });
    expect(diag.primary_profile.rate_amount).toBe(7777.77);
    expect(billingReadsBy("service")).toEqual([]);
    expect(billingReadsBy("caller").length).toBeGreaterThan(0);
    expect(log.rpcs.filter((r) => r === "caller:can_read_billing_data")).toHaveLength(1); // asked once, remembered
    // the caller client carries the caller's own token
    expect(log.clients.some((c) => c.auth === `Bearer ${USER("u-finance")}`)).toBe(true);
  });
  it("if the database answer is an error, billing fails closed", async () => {
    script = BILLING_SCRIPT;
    await call(USER("u-rpcerr"));
    expect(log.toolResults).toEqual([NOT_PERMITTED_RESULT, NOT_PERMITTED_RESULT, NOT_PERMITTED_RESULT, NOT_PERMITTED_RESULT]);
    expect(billingReadsBy("service")).toEqual([]);
    expect(billingReadsBy("caller")).toEqual([]);
  });
  it("resident look-ups and navigation still work for a login without a billing role", async () => {
    script = [{ name: "find_resident", input: { name: "Ann Webb" } }, { name: "get_resident_overview", input: { resident_id: RESIDENT } }, { name: "navigate_ui", input: { screen: "resident_profile", resident_id: RESIDENT, label: "Ann" } }];
    const res = await call(USER("u-cg"));
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.actions).toEqual([{ type: "navigate", screen: "resident_profile", resident_id: RESIDENT, label: "Ann" }]);
    expect(log.toolResults[0].matches[0]).toMatchObject({ resident_id: RESIDENT, name: "Ann Webb", status: "active" });
    expect(log.toolResults[1]).toMatchObject({ name: "Ann Webb", facility: "Home One", llc_id: "LLC-0001" });
    expect(log.rpcs).toEqual([]); // no billing tool, so the role question is never asked
  });
  it("request validation is unchanged for an allowed caller", async () => {
    expect((await call(USER("u-cg"), {})).status).toBe(400);
    expect((await call(USER("u-cg"), { messages: [{ role: "assistant", content: "x" }] })).status).toBe(400);
  });
});
