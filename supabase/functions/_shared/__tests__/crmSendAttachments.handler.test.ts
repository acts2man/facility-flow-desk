// The REAL crm-send-messages handler with a fake Supabase (Auth, Storage as the sender, Storage as the service role) and a stubbed
// Resend. Pins the order: an attachment that cannot be checked and signed stops the request BEFORE Resend is called.
// All values are made up. Nothing here reaches a network, reads a secret or sends mail.
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

const SERVICE = "unit-service-key", ANON = "unit-anon-key";
const BASE = "https://proj.supabase.co";
let resendBodies: any[] = [];
let userSignCalls: Array<{ jwt: string; bucket: string; path: string }> = [];
let serviceSignCalls: Array<{ bucket: string; path: string; seconds: number }> = [];
let readable = new Set<string>();      // paths the signed-in sender may read
let signable = new Set<string>();      // paths that exist for the service role
let logLines: string[] = [];

const fakeClient = (key: string, opts: any) => {
  const jwt = String(opts?.global?.headers?.Authorization ?? "").replace(/^Bearer\s+/i, "");
  const isService = key === SERVICE;
  return {
    auth: { getUser: async (j: string) => (j === "user-jwt" ? { data: { user: { id: "u1", banned_until: null } } } : { data: { user: null } }) },
    storage: {
      from: (bucket: string) => ({
        createSignedUrl: async (path: string, seconds: number) => {
          if (isService) {
            serviceSignCalls.push({ bucket, path, seconds });
            return signable.has(path) ? { data: { signedUrl: `${BASE}/storage/v1/object/sign/${bucket}/${path}?token=SERVER` }, error: null } : { data: null, error: new Error("Object not found") };
          }
          userSignCalls.push({ jwt, bucket, path });
          return jwt === "user-jwt" && readable.has(path) ? { data: { signedUrl: "https://discard.example/x" }, error: null } : { data: null, error: new Error("denied") };
        },
      }),
    },
    from: (table: string) => {
      const q: any = {
        select: () => q, eq: () => q, limit: () => q,
        maybeSingle: async () => ({ data: table === "user_profile" ? { is_active: true } : null }),
        single: async () => ({ data: { message_count: 0 } }),
        insert: async () => ({ error: null }), update: () => q,
        then: (res: any) => res({ data: table === "user_profile" ? [{ email: "staff@example.org" }] : [], error: null }),
      };
      return q;
    },
  };
};
vi.mock("npm:@supabase/supabase-js@2", () => ({ createClient: (_u: string, key: string, opts: any) => fakeClient(key, opts) }));

const env: Record<string, string | undefined> = {};
let handler: (req: Request) => Promise<Response>;
beforeAll(async () => {
  (globalThis as any).Deno = { env: { get: (k: string) => env[k] }, serve: (h: any) => { handler = h; } };
  await import("../../crm-send-messages/index.ts");
});
beforeEach(() => {
  resendBodies = []; userSignCalls = []; serviceSignCalls = []; logLines = [];
  readable = new Set(["attachments/1-a.pdf"]); signable = new Set(["attachments/1-a.pdf", "attachments/2-b.pdf"]);
  for (const k of Object.keys(env)) delete env[k];
  Object.assign(env, { SUPABASE_URL: BASE, SUPABASE_SERVICE_ROLE_KEY: SERVICE, SUPABASE_ANON_KEY: ANON, RESEND_API_KEY: "re_unit", CRON_TOKEN: "unit-cron", SANDBOX_MODE: "true", SANDBOX_REDIRECT_EMAIL: "sandbox@example.org" });
  vi.stubGlobal("fetch", async (_u: string, init: any) => { resendBodies.push(JSON.parse(init.body)); return new Response(JSON.stringify({ id: "msg_1" }), { status: 200 }); });
  const grab = (...a: unknown[]) => { logLines.push(a.map(String).join(" ")); };
  vi.spyOn(console, "log").mockImplementation(grab); vi.spyOn(console, "warn").mockImplementation(grab);
});

const user = { Authorization: "Bearer user-jwt", apikey: ANON };
const call = (body: Record<string, unknown>, headers: Record<string, string> = user) =>
  handler(new Request("https://x/functions/v1/crm-send-messages", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) }));
const mail = (over: Record<string, unknown> = {}) => ({ type: "email", to_email: "someone@example.org", from_email: "support@sacseniorcarecrm.com", subject: "s", text: "t", ...over });
const REF = (path: string, name = "a.pdf") => ({ bucket: "communication-attachments", path, name });

describe("attachments are checked and signed on the server, before Resend", () => {
  it("a readable file is sent as a SERVER-signed 10-minute link; the check ran as the sender", async () => {
    const r = await (await call(mail({ attachments: [REF("attachments/1-a.pdf")] }))).json();
    expect(r.ok).toBe(true);
    expect(resendBodies).toHaveLength(1);
    expect(resendBodies[0].attachments).toEqual([{ path: `${BASE}/storage/v1/object/sign/communication-attachments/attachments/1-a.pdf?token=SERVER`, filename: "a.pdf" }]);
    expect(userSignCalls).toEqual([{ jwt: "user-jwt", bucket: "communication-attachments", path: "attachments/1-a.pdf" }]);
    expect(serviceSignCalls).toEqual([{ bucket: "communication-attachments", path: "attachments/1-a.pdf", seconds: 600 }]);
  });
  it("a file the sender may NOT read: plain error, Resend never called, the service role never signs it", async () => {
    const r = await (await call(mail({ attachments: [REF("attachments/2-b.pdf", "b.pdf")] }))).json();
    expect(r.error).toBe("attachment_unavailable");
    expect(r.message).toMatch(/b\.pdf/);
    expect(r.message).toMatch(/Nothing was emailed/);
    expect(resendBodies).toHaveLength(0);
    expect(serviceSignCalls).toHaveLength(0);
  });
  it("one good and one bad file: the whole request fails, nothing is sent", async () => {
    const r = await (await call(mail({ attachments: [REF("attachments/1-a.pdf"), REF("attachments/2-b.pdf", "b.pdf")] }))).json();
    expect(r.error).toBe("attachment_unavailable");
    expect(resendBodies).toHaveLength(0);
  });
  it("a file that exists for the sender but cannot be signed fails the whole request, with no fallback link", async () => {
    signable.delete("attachments/1-a.pdf");
    const r = await (await call(mail({ attachments: [REF("attachments/1-a.pdf")] }))).json();
    expect(r.error).toBe("attachment_unavailable");
    expect(resendBodies).toHaveLength(0);
  });
  it("a link on another host, or in another bucket, is refused before any Storage call", async () => {
    for (const u of ["https://evil.example.org/storage/v1/object/public/communication-attachments/attachments/1-a.pdf", `${BASE}/storage/v1/object/public/resident-documents/x/y.pdf`, "https://example.org/a.pdf"]) {
      const r = await (await call(mail({ attachment_urls: [u] }))).json();
      expect(r.error).toBe("attachment_invalid");
    }
    expect(resendBodies).toHaveLength(0);
    expect(userSignCalls).toHaveLength(0);
    expect(serviceSignCalls).toHaveLength(0);
  });
  it("an older browser that still sends a signed link: the link is NOT forwarded; the file is re-checked and re-signed", async () => {
    const old = `${BASE}/storage/v1/object/sign/communication-attachments/attachments/1-a.pdf?token=BROWSER_MADE`;
    const r = await (await call(mail({ attachment_urls: [old] }))).json();
    expect(r.ok).toBe(true);
    expect(JSON.stringify(resendBodies[0])).not.toContain("BROWSER_MADE");
    expect(resendBodies[0].attachments[0].path).toContain("token=SERVER");
  });
  it("ROLLOUT, function deployed before the app updates: the OLD app's two link shapes both work, so no send fails in that gap", async () => {
    // Today (bucket still public, nothing signed) the old composers send the stored public link; once the bucket is private they send a browser-signed link.
    for (const url of [
      `${BASE}/storage/v1/object/public/communication-attachments/attachments/1-a.pdf`,
      `${BASE}/storage/v1/object/sign/communication-attachments/attachments/1-a.pdf?token=OLD_APP_TOKEN`,
    ]) {
      resendBodies = [];
      const r = await (await call(mail({ attachment_urls: [url] }))).json();
      expect(r.ok).toBe(true);
      expect(resendBodies[0].attachments).toEqual([{ path: `${BASE}/storage/v1/object/sign/communication-attachments/attachments/1-a.pdf?token=SERVER`, filename: "a.pdf" }]);
    }
    // and a new-app ref and an old-app link in the SAME request (a tab mid-update) are both honoured
    resendBodies = [];
    signable.add("attachments/3-c.pdf"); readable.add("attachments/3-c.pdf");
    const mixed = await (await call(mail({
      attachments: [REF("attachments/1-a.pdf")],
      attachment_urls: [`${BASE}/storage/v1/object/public/communication-attachments/attachments/3-c.pdf`],
    }))).json();
    expect(mixed.ok).toBe(true);
    expect(resendBodies[0].attachments.map((a: any) => a.filename)).toEqual(["a.pdf", "c.pdf"]);
  });
  it("the service key cannot attach files (no sender whose access could be checked)", async () => {
    const r = await (await call(mail({ attachments: [REF("attachments/1-a.pdf")] }), { apikey: SERVICE })).json();
    expect(r.error).toBe("attachment_not_allowed");
    expect(resendBodies).toHaveLength(0);
  });
  it("no attachments: unchanged behaviour, no Storage call", async () => {
    const r = await (await call(mail())).json();
    expect(r.ok).toBe(true);
    expect(resendBodies[0].attachments).toBeUndefined();
    expect(userSignCalls.length + serviceSignCalls.length).toBe(0);
  });
  it("neither a caller link nor a server-signed token is written to the logs", async () => {
    await call(mail({ attachments: [REF("attachments/1-a.pdf")] }));
    await call(mail({ attachment_urls: [`${BASE}/storage/v1/object/sign/communication-attachments/attachments/1-a.pdf?token=BROWSER_MADE`] }));
    const all = logLines.join("\n");
    expect(all).not.toMatch(/BROWSER_MADE|token=SERVER|user-jwt/);
  });
});
