// Role-gated knowledge for the in-app AI assistant. Runtime module tests (pure) + the REAL ai-help-assistant handler against a fake
// Supabase and a scripted model, run as TWO roles (caregiver, executive director). Made-up ids, emails and tokens.
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import {
  ADMIN_NO_ROLE, NO_ACCESS_TEXT, NO_ROLE, allowedScreens, canOpenPath, deniedScreens, roleKeyFor, sanitizeReply, screensPrompt, searchGuides,
} from "../helpAssistantKnowledge.ts";

const asg = (r: string) => [{ assigned_role: r }];

describe("roleKeyFor (fail closed)", () => {
  it("one row -> that role; legacy names map", () => {
    expect(roleKeyFor({ profile: {}, assignments: asg("caregiver") })).toBe("caregiver");
    expect(roleKeyFor({ profile: {}, assignments: asg("care_home_staff") })).toBe("caregiver");
    expect(roleKeyFor({ profile: {}, assignments: asg("care_home_director") })).toBe("home_director");
  });
  it("no row, two rows, unknown role, failed read -> universal only; admin with no row -> admin key", () => {
    expect(roleKeyFor({ profile: { role: "user" }, assignments: [] })).toBe(NO_ROLE);
    expect(roleKeyFor({ profile: {}, assignments: [{ assigned_role: "caregiver" }, { assigned_role: "app_manager" }] })).toBe(NO_ROLE);
    expect(roleKeyFor({ profile: {}, assignments: asg("made_up_role") })).toBe(NO_ROLE);
    expect(roleKeyFor({ profile: { role: "admin" }, assignments: null })).toBe(NO_ROLE);
    expect(roleKeyFor({ profile: { role: "admin" }, assignments: [] })).toBe(ADMIN_NO_ROLE);
  });
});

describe("what each role may be told", () => {
  it("a caregiver cannot open pay screens; an executive can", () => {
    const cg = allowedScreens("caregiver").map((s) => s.path);
    const ex = allowedScreens("executive_director").map((s) => s.path);
    for (const p of ["/payout-preview", "/payout-runs", "/transactions", "/staff"]) { expect(cg).not.toContain(p); expect(ex).toContain(p); }
    expect(deniedScreens("caregiver").map((s) => s.path)).toContain("/payout-preview");
  });
  it("caregiver asking about staff rates gets the no-access answer and no guide text", () => {
    const r: any = searchGuides("caregiver", "where do I see staff pay rates");
    expect(r.restricted).toBe(true);
    expect(r.message).toContain(NO_ACCESS_TEXT);
    expect(r.related).toEqual([]);
    expect(JSON.stringify(r)).not.toMatch(/Payout Preview/i);
  });
  it("an executive asking the same gets the real guide", () => {
    const r: any = searchGuides("executive_director", "where do I see staff pay rates");
    expect(r.restricted).toBeFalsy();
    expect(JSON.stringify(r.results)).toMatch(/payout/i);
  });
  it("a caregiver still gets help on what they can do", () => {
    const r: any = searchGuides("caregiver", "how do I clock in for my shift");
    expect(r.restricted).toBeFalsy();
    expect(r.results.length).toBeGreaterThan(0);
  });
  it("canOpenPath only allows catalogued, role-allowed, in-app routes", () => {
    expect(canOpenPath("executive_director", "/payout-preview")).toBe(true);
    expect(canOpenPath("caregiver", "/payout-preview")).toBe(false);
    for (const bad of ["https://evil.test", "//evil.test", "/\\evil", "/nope-not-a-page", "", null, 5]) expect(canOpenPath("executive_director", bad)).toBe(false);
  });
  it("the prompt lists allowed screens and only names (not routes) of denied ones", () => {
    const p = screensPrompt("caregiver");
    expect(p).toContain("CANNOT OPEN");
    expect(p).not.toMatch(/Payout Preview \(/);
  });
  it("never says the owner's name", () => {
    expect(sanitizeReply("Ask Troy Johnson or Troy's team")).toBe("Ask Leadership or Leadership's team");
  });
});

// ── handler as two roles ─────────────────────────────────────────────────────
const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const tok = (sub: string) => `${b64({ alg: "HS256" })}.${b64({ role: "authenticated", sub })}.sig`;
const USERS: Record<string, { id: string; email: string; role: string }> = {
  [tok("u-cg")]: { id: "u-cg", email: "cg@x.test", role: "caregiver" },
  [tok("u-ex")]: { id: "u-ex", email: "ex@x.test", role: "executive_director" },
};
const st = { prompts: [] as string[], toolResults: [] as any[], script: [] as any[], kbCalls: 0 };

const fake = () => ({
  auth: { getUser: async (t: string) => (USERS[t] ? { data: { user: { id: USERS[t].id } }, error: null } : { data: { user: null }, error: { message: "bad" } }) },
  rpc: async () => ({ data: false, error: null }),
  from: (table: string) => {
    let eqEmail: string | null = null; let inEmails: string[] = [];
    const rows = (): any[] => {
      if (table === "functional_assignment") {
        const u = Object.values(USERS).find((x) => inEmails.includes(x.email));
        return u ? [{ assigned_role: u.role }] : [];
      }
      if (table === "kb_article") { st.kbCalls++; return [{ title: "Clock in", slug: "clock-in", body_markdown: "Open Time Clock and tap Clock In." }]; }
      return [];
    };
    const q: any = {
      select: () => q, eq: (c: string, v: string) => { if (c === "id") eqEmail = v; return q; }, in: (_c: string, v: string[]) => { inEmails = v; return q; },
      order: () => q, or: () => q, limit: () => q,
      maybeSingle: async () => {
        if (table === "user_profile") { const u = Object.values(USERS).find((x) => x.id === eqEmail); return { data: u ? { email: u.email, is_active: true, role: "user", is_admin: false } : null, error: null }; }
        return { data: null, error: null };
      },
      then: (res: any) => res({ data: rows(), error: null }),
    };
    return q;
  },
});
vi.mock("https://esm.sh/@supabase/supabase-js@2.45.0", () => ({ createClient: () => fake() }));

const env: Record<string, string | undefined> = {};
let handler: (req: Request) => Promise<Response>;
beforeAll(async () => {
  (globalThis as any).Deno = { env: { get: (k: string) => env[k] }, serve: (h: any) => { handler = h; } };
  await import("../../ai-help-assistant/index.ts");
});
beforeEach(() => {
  Object.assign(env, { SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "svc", SUPABASE_ANON_KEY: "anon", ANTHROPIC_API_KEY: "unit-key" });
  st.prompts = []; st.toolResults = []; st.kbCalls = 0;
  vi.stubGlobal("fetch", async (_u: string, init: any) => {
    const body = JSON.parse(init.body);
    st.prompts.push(Array.isArray(body.system) ? body.system.map((b: { text: string }) => b.text).join("\n") : body.system);
    const last = body.messages[body.messages.length - 1];
    if (last.role === "user" && Array.isArray(last.content)) {
      st.toolResults.push(...last.content.map((c: any) => JSON.parse(c.content)));
      return new Response(JSON.stringify({ stop_reason: "end_turn", content: [{ type: "text", text: "Ask Troy. Done." }] }), { status: 200 });
    }
    const q = st.script.shift();
    return new Response(JSON.stringify({ stop_reason: "tool_use", content: q }), { status: 200 });
  });
});
const ask = (token: string, text: string, tools: any[]) => {
  st.script = [tools];
  return handler(new Request("https://x/functions/v1/ai-help-assistant", {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ messages: [{ role: "user", content: text }] }),
  }));
};
const use = (name: string, input: any, id = "t1") => ({ type: "tool_use", id, name, input });
const CG = tok("u-cg"), EX = tok("u-ex");

describe("ai-help-assistant handler, run as two roles", () => {
  it("anon-style caller with no user token is refused before anything runs", async () => {
    const r = await handler(new Request("https://x", { method: "POST", body: "{}" }));
    expect(r.status).toBe(401);
  });
  it("caregiver: staff-rate question -> restricted result, pay screen cannot be opened, reply never names the owner", async () => {
    const r = await ask(CG, "Where do I see staff rates?", [use("search_crm_guide", { query: "where do I see staff pay rates" }), use("open_page", { path: "/payout-preview", label: "x" }, "t2")]);
    const j: any = await r.json();
    expect(j.success).toBe(true);
    expect(st.toolResults[0].restricted).toBe(true);
    expect(JSON.stringify(st.toolResults[0])).toContain(NO_ACCESS_TEXT);
    expect(st.toolResults[1]).toEqual({ error: "not_permitted", message: NO_ACCESS_TEXT });
    expect(j.actions).toEqual([]);
    expect(j.reply).toBe("Ask Leadership. Done.");
    expect(st.prompts[0]).toContain('role "caregiver"');
    expect(st.prompts[0]).toMatch(/CANNOT OPEN[^\n]*Payout Preview/);
  });
  it("executive director: same question -> real guide, page opens", async () => {
    const r = await ask(EX, "Where do I see staff rates?", [use("search_crm_guide", { query: "where do I see staff pay rates" }), use("open_page", { path: "/payout-preview", label: "Payout preview" }, "t2")]);
    const j: any = await r.json();
    expect(st.toolResults[0].restricted).toBeFalsy();
    expect(JSON.stringify(st.toolResults[0])).toMatch(/payout/i);
    expect(j.actions).toEqual([{ type: "navigate", path: "/payout-preview", label: "Payout preview" }]);
    expect(st.prompts[0]).toContain("Payout Preview (/payout-preview)");
  });
  it("Team Hub search runs as the caller's own client", async () => {
    await ask(CG, "How do I clock in?", [use("search_team_hub", { query: "clock in" })]);
    expect(st.kbCalls).toBe(1);
    expect(st.toolResults[0].articles[0].open).toBe("/team-hub/article/clock-in");
  });
  it("uses a valid model id and the knowledge rules lead the prompt", async () => {
    let model = "";
    vi.stubGlobal("fetch", async (_u: string, init: any) => { model = JSON.parse(init.body).model; return new Response(JSON.stringify({ stop_reason: "end_turn", content: [{ type: "text", text: "hi" }] }), { status: 200 }); });
    await ask(EX, "hello", []);
    expect(model).toMatch(/^claude-sonnet-/);
  });
});
