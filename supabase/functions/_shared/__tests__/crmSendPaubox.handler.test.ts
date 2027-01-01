// The REAL crm-send-messages handler against a fake Supabase and a fake network: what goes to Paubox, what goes to Resend,
// and that a protected email never falls back to Resend. Addresses and keys below are made up.
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

const STORE = "https://x.supabase.co/storage/v1/object/sign/communication-attachments/u/1-note.pdf?token=t";
const state: any = {};
const fake = () => ({
  rpc: async () => ({ data: [], error: null }),
  auth: { getUser: async () => ({ data: { user: null } }) },
  schema: () => fake(),
  storage: { from: () => ({ list: async () => ({ data: [], error: null }), info: async () => ({ data: null, error: null }) }) },
  from: (table: string) => {
    let insert: any = null;
    const q: any = new Proxy({}, {
      get: (_t, k: string) => {
        if (k === "insert") return (row: any) => { insert = row; if (table === "communication_message") state.saved.push(row); return q; };
        if (k === "single") return async () => ({ data: { id: "m1" }, error: null });
        if (k === "maybeSingle") return async () => table === "app_config"
          ? (state.modeError ? { data: null, error: { message: "x" } } : { data: state.mode == null ? null : { value: state.mode }, error: null })
          : { data: null, error: null };
        if (k === "then") return (res: any) => res(
          table === "communication_message" && !insert
            ? (state.threadError ? { data: null, error: { message: "x" } } : { data: state.secureThread ? [{ id: "m0" }] : [], error: null })
            : { data: [], error: null });
        return () => q;
      },
    });
    return q;
  },
});
vi.mock("npm:@supabase/supabase-js@2", () => ({ createClient: () => fake() }));
vi.mock("https://esm.sh/@supabase/supabase-js@2", () => ({ createClient: () => fake() }));

const env: Record<string, string | undefined> = {};
let handler: (r: Request) => Promise<Response>;
beforeAll(async () => {
  (globalThis as any).Deno = { env: { get: (k: string) => env[k] }, serve: (h: any) => { handler = h; } };
  await import("../../crm-send-messages/index.ts");
});
beforeEach(() => {
  Object.assign(state, { mode: "on", modeError: false, threadError: false, secureThread: false, saved: [], calls: [], paubox: { status: 200, body: { sourceTrackingId: "trk-1", data: "Service OK" } } });
  Object.assign(env, { SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "svc", SUPABASE_ANON_KEY: "anon", RESEND_API_KEY: "re", PAUBOX_API_KEY: "pb", SANDBOX_MODE: "false", SANDBOX_REDIRECT_EMAIL: "safe@example.test" });
  vi.stubGlobal("fetch", async (url: any, init: any = {}) => {
    const u = String(url);
    state.calls.push({ u, auth: init.headers?.Authorization, body: init.body ? JSON.parse(init.body) : null });
    if (u.includes("api.paubox.com")) return new Response(JSON.stringify(state.paubox.body), { status: state.paubox.status });
    if (u.includes("api.resend.com")) return new Response(JSON.stringify({ id: "re-1" }), { status: 200 });
    return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "application/pdf" } });
  });
});

const send = async (o: any = {}) => {
  const r = await handler(new Request("https://x/f", { method: "POST", body: JSON.stringify({
    type: "email", to_email: "pat@example.test", subject: "Hello", body_html: "<p>Hi</p>", html: "<p>Hi</p>", text: "Hi",
    from_email: "billing@inbox.sacseniorcarecrm.com", from_display_name: "Billing", thread_id: "t1", ...o }) }));
  return r.json();
};
const to = (host: string) => state.calls.filter((c: any) => c.u.includes(host));

describe("crm-send-messages, protected email", () => {
  it("ordinary mail still goes to Resend", async () => {
    const out = await send();
    expect(out.resend_id).toBe("re-1");
    expect(to("api.paubox.com")).toHaveLength(0);
    expect(state.saved[0].from_email).toBe("billing@inbox.sacseniorcarecrm.com");
  });

  it("a ticked email goes to Paubox only, from the secure address", async () => {
    const out = await send({ protected: true, cc: "placement@inbox.sacseniorcarecrm.com", attachment_urls: [STORE] });
    expect(out).toMatchObject({ resend_id: "paubox:trk-1", protected: true });
    expect(to("api.resend.com")).toHaveLength(0);
    const [c] = to("api.paubox.com");
    expect(c.auth).toBe("Bearer pb");
    const m = c.body.data.message;
    expect(m.recipients).toEqual(["pat@example.test"]);
    expect(m.cc).toEqual(["placement@secure.sacseniorcarecrm.com"]);
    expect(m.headers.from).toBe("Billing <billing@secure.sacseniorcarecrm.com>");
    expect(m.headers["reply-to"]).toBe("billing@secure.sacseniorcarecrm.com");
    expect(m.allowNonTLS).toBe(false);
    expect(m.attachments).toEqual([{ fileName: "note.pdf", contentType: "application/pdf", content: "AQID" }]);
    expect(state.saved[0]).toMatchObject({ from_email: "billing@secure.sacseniorcarecrm.com", resend_email_id: "paubox:trk-1" });
  });

  it("Anthem on BCC and a protected conversation are protected without a tick", async () => {
    await send({ bcc: "a@anthem.com" });
    state.secureThread = true;
    await send();
    expect(to("api.paubox.com")).toHaveLength(2);
    expect(to("api.resend.com")).toHaveLength(0);
  });

  it.each([
    ["no key", () => { env.PAUBOX_API_KEY = undefined; }, {}],
    ["switch off", () => { state.mode = "off"; }, {}],
    ["setting missing", () => { state.mode = null; }, {}],
    ["setting unreadable", () => { state.modeError = true; }, {}],
    ["daily limit", () => { state.paubox = { status: 429, body: { errors: [{ code: 429 }] } }; }, {}],
    ["no tracking id", () => { state.paubox = { status: 200, body: {} }; }, {}],
    ["company inbox", () => {}, { from_email: "office@company.test" }],
    ["file outside our storage", () => {}, { attachment_urls: ["https://elsewhere.test/storage/v1/object/public/a/b.pdf"] }],
  ])("is refused, never sent by Resend: %s", async (_n, arrange, extra) => {
    arrange();
    const out = await send({ protected: true, ...extra });
    expect(out.error).toBe("protected_email_not_sent");
    expect(out.detail).toBeTruthy();
    expect(to("api.resend.com")).toHaveLength(0);
    expect(state.saved).toHaveLength(0);
  });

  it("an unchecked conversation is refused, and an unreadable setting does not stop ordinary mail", async () => {
    state.threadError = true;
    expect((await send()).error).toBe("protected_email_not_sent");
    state.threadError = false; state.modeError = true;
    expect((await send()).resend_id).toBe("re-1");
  });

  it("the test sandbox redirects a protected email too", async () => {
    env.SANDBOX_MODE = "true";
    await send({ protected: true, cc: "other@example.test" });
    const m = to("api.paubox.com")[0].body.data.message;
    expect(m.recipients).toEqual(["safe@example.test"]);
    expect(m.cc).toBeUndefined();
  });
});
