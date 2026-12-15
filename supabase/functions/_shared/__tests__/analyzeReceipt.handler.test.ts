// The REAL analyze-receipt handler against a fake Supabase and a stubbed Anthropic. Made-up tokens and ids.
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

const PENDING_ID = "5b1f0c2e-1111-4222-8333-444455556666";
const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const jwt = (payload: Record<string, unknown>) => `${b64({ alg: "HS256" })}.${b64(payload)}.sig`;
const USER = jwt({ role: "authenticated", sub: "u1" });
const ANON = jwt({ role: "anon" });

const st = {
  profileActive: true as boolean | null,
  pending: { id: PENDING_ID, status: "pending", amount: 10, vendor_name: "Shop", transaction_date: "2026-12-01" } as any,
  downloads: [] as string[],
  claims: [] as any[],
  claimAnswer: { data: { ok: true }, error: null } as any,
  anthropicCalls: 0,
  events: [] as string[],
};
const fake = () => ({
  auth: { getUser: async (t: string) => (t === USER ? { data: { user: { id: "u1" } }, error: null } : { data: { user: null }, error: { message: "bad" } }) },
  rpc: async (fn: string, args: any) => { st.events.push("rpc:" + fn); st.claims.push(args); return st.claimAnswer; },
  storage: { from: () => ({ download: async (path: string) => { st.downloads.push(path); st.events.push("download"); return { data: new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }), error: null }; } }) },
  from: (table: string) => {
    const q: any = {
      select: () => q, eq: () => q,
      maybeSingle: async () => {
        if (table === "user_profile") return { data: st.profileActive === null ? null : { is_active: st.profileActive }, error: null };
        if (table === "receipt_pending") return { data: st.pending, error: null };
        return { data: null, error: null };
      },
      then: (res: any) => res({ data: table === "expense_category" ? [{ code: "6100", name: "Supplies" }] : table === "facility" ? [] : [], error: null }),
    };
    return q;
  },
});
vi.mock("https://esm.sh/@supabase/supabase-js@2.45.0", () => ({ createClient: () => fake() }));

const env: Record<string, string | undefined> = {};
let handler: (req: Request) => Promise<Response>;
beforeAll(async () => {
  (globalThis as any).Deno = { env: { get: (k: string) => env[k] }, serve: (h: any) => { handler = h; } };
  await import("../../analyze-receipt/index.ts");
});
beforeEach(() => {
  Object.assign(env, { SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "svc", ANTHROPIC_API_KEY: "unit-key" });
  st.profileActive = true; st.pending = { id: PENDING_ID, status: "pending", amount: 10, vendor_name: "Shop", transaction_date: "2026-12-01" };
  st.downloads = []; st.claims = []; st.events = []; st.anthropicCalls = 0; st.claimAnswer = { data: { ok: true }, error: null };
  vi.stubGlobal("fetch", async () => {
    st.anthropicCalls++; st.events.push("anthropic");
    return new Response(JSON.stringify({ content: [{ type: "text", text: '{"merchant":"Shop","receipt_total":10,"suggested_lines":[],"confidence":"low"}' }] }), { status: 200 });
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
const call = (body: Record<string, unknown>, auth: string | null = `Bearer ${USER}`) =>
  handler(new Request("https://x/functions/v1/analyze-receipt", {
    method: "POST", headers: { "Content-Type": "application/json", ...(auth ? { Authorization: auth } : {}) },
    body: JSON.stringify({ submission_token: "tok", ...body }),
  }));
const PNG64 = btoa("abc");

describe("caller", () => {
  it("no credential, the anon key, and an inactive login are all refused with the invalid_token answer, before any read of the request", async () => {
    for (const a of [null, `Bearer ${ANON}`]) {
      const r = await call({ receipt_base64: PNG64, media_type: "image/png" }, a);
      expect(r.status).toBe(401);
      expect((await r.json()).reason).toBe("invalid_token");
    }
    st.profileActive = false;
    expect((await call({ receipt_base64: PNG64, media_type: "image/png" })).status).toBe(401);
    st.profileActive = null;
    expect((await call({ receipt_base64: PNG64, media_type: "image/png" })).status).toBe(401);
    expect(st.anthropicCalls).toBe(0);
    expect(st.claims).toHaveLength(0);
  });
  it("a signed-in login with base64 bytes (what the page sends) is analysed, and one claim is made first", async () => {
    const r = await call({ receipt_base64: PNG64, media_type: "image/png" });
    expect((await r.json()).ok).toBe(true);
    expect(st.claims).toHaveLength(1);
    expect(st.claims[0]).toMatchObject({ p_user_id: "u1", p_pending_id: PENDING_ID });
    expect(st.events.indexOf("rpc:receipt_analysis_claim")).toBeLessThan(st.events.indexOf("anthropic"));
  });
});

describe("receipt_path is bound to this request", () => {
  it("its own upload is downloaded and analysed", async () => {
    const r = await call({ receipt_path: `receipts/${PENDING_ID}/1765-0.png` });
    expect((await r.json()).ok).toBe(true);
    expect(st.downloads).toEqual([`receipts/${PENDING_ID}/1765-0.png`]);
  });
  it("a full public URL of its own upload still works (normalised first)", async () => {
    await call({ receipt_path: `https://x.supabase.co/storage/v1/object/public/billing-documents/receipts/${PENDING_ID}/1765-0.png` });
    expect(st.downloads).toEqual([`receipts/${PENDING_ID}/1765-0.png`]);
  });
  it("any other object is refused BEFORE a download, a claim or a model call", async () => {
    for (const p of ["invoices/INV-0001.pdf", "receipts/5b1f0c2e-9999-4222-8333-444455556666/1.png", `receipts/${PENDING_ID}/../x/1.png`, `receipts/${PENDING_ID}/sub/1.png`, "statements/jan.pdf"]) {
      const j = await (await call({ receipt_path: p })).json();
      expect(j, p).toEqual({ ok: false, reason: "analysis_failed" });
    }
    expect(st.downloads).toHaveLength(0);
    expect(st.claims).toHaveLength(0);
    expect(st.anthropicCalls).toBe(0);
  });
});

describe("cost limit", () => {
  it("over the limit: 429, and the model is NOT called", async () => {
    st.claimAnswer = { data: { ok: false, reason: "user_limit" }, error: null };
    const r = await call({ receipt_base64: PNG64, media_type: "image/png" });
    expect(r.status).toBe(429);
    expect((await r.json()).reason).toBe("rate_limited");
    expect(st.anthropicCalls).toBe(0);
  });
  it("claim function missing or erroring: 503 and the model is NOT called (fails closed)", async () => {
    st.claimAnswer = { data: null, error: { message: "function does not exist" } };
    const r = await call({ receipt_base64: PNG64, media_type: "image/png" });
    expect(r.status).toBe(503);
    expect(st.anthropicCalls).toBe(0);
  });
  it("a closed request (status approved) is refused with no claim", async () => {
    st.pending.status = "approved";
    expect((await call({ receipt_base64: PNG64, media_type: "image/png" })).status).toBe(401);
    expect(st.claims).toHaveLength(0);
  });
});
