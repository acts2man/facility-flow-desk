// The AI Help Desk assistant (ai-help-assistant) must not hand out resident billing data to a caller who is not a
// signed-in, active staff login with a billing role. Pure rules first, then the real handler against a fake Supabase and
// a scripted model: what the signed-out, wrong-role and billing seats each get back, and which client read what.

import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { state, resetLog, SERVICE_KEY, type Seat } from "./helpers/fakeSupabase.ts";
import { FIXTURE_ROWS, HOME_A, R } from "./helpers/residentFixture.ts";
import { authorizeCaller, isBillingTool, BILLING_TOOLS, NOT_PERMITTED_RESULT } from "../helpAssistantAccess.ts";

const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const jwt = (payload: Record<string, unknown>) => `${b64({ alg: "HS256", typ: "JWT" })}.${b64(payload)}.sig`;
const ANON = jwt({ role: "anon", iss: "supabase" });
const USER = (sub: string) => jwt({ role: "authenticated", sub });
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
    expect(await run(`Bearer ${USER("u1")}`)).toEqual({ ok: true, userId: "u1", token: USER("u1"), profile: profiles.u1 });
  });
  it("exactly the four billing tools are billing tools", () => {
    expect([...BILLING_TOOLS].sort()).toEqual(["diagnose_missing_invoice", "get_account_summary", "get_billing_profiles", "get_invoices"]);
    for (const t of ["find_resident", "get_resident_overview", "navigate_ui", "x", undefined, 5]) expect(isBillingTool(t), String(t)).toBe(false);
  });
});

// ── The real handler ───────────────────────────────────────────────────────────

const seat = (id: string, fa: string[], billing: Seat["billing"], extra: Partial<Seat> = {}): Seat => ({ id, email: `${id}@x.com`, active: true, fa, billing, ...extra });
const SEATS: Record<string, Seat> = {
  [USER("u-finance")]: seat("u-finance", ["accounting_manager"], true),
  [USER("u-cg")]: seat("u-cg", ["caregiver"], false, { homes: [HOME_A] }),
  [USER("u-hd")]: seat("u-hd", ["home_director"], false),
  [USER("u-inactive")]: seat("u-inactive", ["executive_director"], true, { active: false }),
  [USER("u-rpcerr")]: seat("u-rpcerr", ["accounting_manager"], "error"),
};
const RESIDENT = R.AVERY;
const BILLING_TABLES = ["billing_profile", "payer_alias", "accounting_invoice"];
const log = { toolResults: [] as any[], anthropicCalls: 0 };
let script: { name: string; input: any }[] = [];

vi.mock("https://esm.sh/@supabase/supabase-js@2.45.0", async () => {
  const m = await import("./helpers/fakeSupabase.ts");
  return { createClient: m.createClient };
});

let handler: (req: Request) => Promise<Response>;
beforeAll(async () => {
  state.seats = SEATS; state.rows = FIXTURE_ROWS;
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
beforeEach(() => { resetLog(); log.toolResults.length = 0; log.anthropicCalls = 0; script = []; });

const call = (token: string | null, body: unknown = { messages: [{ role: "user", content: "hi" }] }) =>
  handler(new Request("https://x/functions/v1/ai-help-assistant", { method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }));
const BILLING_SCRIPT = [
  { name: "get_billing_profiles", input: { resident_id: RESIDENT } }, { name: "get_invoices", input: { resident_id: RESIDENT } },
  { name: "get_account_summary", input: { resident_id: RESIDENT } }, { name: "diagnose_missing_invoice", input: { resident_id: RESIDENT } },
];
const billingReadsBy = (who: string) => state.log.reads.filter((r) => r.client === who && BILLING_TABLES.includes(r.table));

describe("ai-help-assistant handler: who gets in", () => {
  it("signed out (no header) and anon key only → 401, nothing read, no model call", async () => {
    for (const t of [null, ANON, "sb_publishable_abc"]) {
      const res = await call(t);
      expect(res.status, String(t)).toBe(401);
      expect(await res.json()).toEqual({ success: false, error: "sign-in required" });
    }
    expect(state.log.reads.filter((r) => r.table !== "user_profile")).toEqual([]);
    expect(log.anthropicCalls).toBe(0);
  });
  it("401 even when the body would have been valid and asks for billing data", async () => {
    script = BILLING_SCRIPT;
    const res = await call(ANON, { messages: [{ role: "user", content: "show Avery Testwood's rate" }] });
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
      state.log.reads.length = 0; log.toolResults.length = 0;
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
    expect(inv.invoices[0].number).toBe("INV-AVERY");
    expect(summary).toEqual({ invoice_count: 1, total_billed: 100, total_paid: 60, outstanding_balance: 40 });
    expect(diag.primary_profile.rate_amount).toBe(7777.77);
    expect(billingReadsBy("service")).toEqual([]);
    expect(billingReadsBy("caller").length).toBeGreaterThan(0);
    expect(state.log.rpcs.filter((r) => r === "caller:can_read_billing_data")).toHaveLength(1); // asked once, remembered
    expect(state.log.clients.some((c) => c.auth === `Bearer ${USER("u-finance")}`)).toBe(true);
  });
  it("if the database answer is an error, billing fails closed", async () => {
    script = BILLING_SCRIPT;
    await call(USER("u-rpcerr"));
    expect(log.toolResults).toEqual([NOT_PERMITTED_RESULT, NOT_PERMITTED_RESULT, NOT_PERMITTED_RESULT, NOT_PERMITTED_RESULT]);
    expect(billingReadsBy("service")).toEqual([]);
    expect(billingReadsBy("caller")).toEqual([]);
  });
  it("resident look-ups and navigation still work for a login without a billing role (own home)", async () => {
    script = [{ name: "find_resident", input: { name: "Avery Testwood" } }, { name: "get_resident_overview", input: { resident_id: RESIDENT } }, { name: "navigate_ui", input: { screen: "resident_profile", resident_id: RESIDENT, label: "Avery" } }];
    const res = await call(USER("u-cg"));
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.actions).toEqual([{ type: "navigate", screen: "resident_profile", resident_id: RESIDENT, label: "Avery" }]);
    expect(log.toolResults[0].matches[0]).toMatchObject({ resident_id: RESIDENT, name: "Avery Testwood", status: "active" });
    expect(log.toolResults[1]).toMatchObject({ name: "Avery Testwood", facility: "Home A", llc_id: "LLC-0001" });
    expect(state.log.rpcs).toEqual([]); // no billing tool, so the role question is never asked
  });
  it("request validation is unchanged for an allowed caller", async () => {
    expect((await call(USER("u-cg"), {})).status).toBe(400);
    expect((await call(USER("u-cg"), { messages: [{ role: "assistant", content: "x" }] })).status).toBe(400);
  });
});
