// The REAL paubox-inbound handler against a fake Supabase and network. Secrets and addresses are made up.
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { createHmac } from "node:crypto";
import fs from "node:fs";
import { DEPT_BY_LOCAL, isPauboxUrl } from "../pauboxInbound.ts";

const SECRET = "whsec_unit-test";
const s: any = {};
const fake = () => ({
  storage: { from: (b: string) => ({ upload: async (path: string, bytes: Uint8Array) => { s.uploads.push({ b, path, n: bytes.length }); return { error: null }; } }) },
  from: (table: string) => {
    let mode = "select", payload: any = null; const cond: any = {};
    const run = () => {
      if (mode === "insert") {
        if (s.fail === table) return { data: null, error: { code: "X" } };
        if (table === "resend_webhook_seen") {
          if (s.seen[payload.svix_id]) return { data: null, error: { code: "23505" } };
          s.seen[payload.svix_id] = { first_seen_at: new Date().toISOString(), completed_at: null };
        }
        (s.rows[table] ??= []).push(...(Array.isArray(payload) ? payload : [payload]));
        return { data: { id: table + "-1" }, error: null };
      }
      if (table === "resend_webhook_seen") {
        const row = s.seen[cond.svix_id];
        if (mode === "delete") delete s.seen[cond.svix_id];
        if (mode === "update" && row) Object.assign(row, payload);
        return { data: mode === "update" ? [{ svix_id: cond.svix_id }] : row ?? null, error: null };
      }
      if (mode === "update") { s.updates.push({ table, payload }); return { data: null, error: null }; }
      if (table === "communication_message") return { data: s.filed ? [{ id: "m" }] : [], error: null };
      if (table === "communication_thread") { s.find = cond; return { data: s.thread, error: null }; }
      if (table === "user_profile") return { data: cond.inbox_email === "pat@inbox.sacseniorcarecrm.com" ? { id: "u-pat" } : null, error: null };
      return { data: null, error: null };
    };
    const q: any = {};
    for (const k of ["select", "order", "limit", "is"]) q[k] = () => q;
    for (const k of ["eq", "ilike"]) q[k] = (c: string, v: unknown) => { cond[c] = v; return q; };
    q.insert = (r: any) => { mode = "insert"; payload = r; return q; };
    q.update = (r: any) => { mode = "update"; payload = r; return q; };
    q.delete = () => { mode = "delete"; return q; };
    q.single = q.maybeSingle = async () => run();
    q.then = (res: any) => res(run());
    return q;
  },
});
vi.mock("npm:@supabase/supabase-js@2", () => ({ createClient: () => fake() }));

const env: Record<string, string | undefined> = {};
let handler: (r: Request) => Promise<Response>;
beforeAll(async () => {
  (globalThis as any).Deno = { env: { get: (k: string) => env[k] }, serve: (h: any) => { handler = h; } };
  await import("../../paubox-inbound/index.ts");
});
beforeEach(() => {
  Object.assign(env, { SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "svc", PAUBOX_API_KEY: "pb", PAUBOX_WEBHOOK_SECRET: SECRET });
  Object.assign(s, { seen: {}, rows: {}, updates: [], uploads: [], fetches: [], thread: null, filed: false, fail: null, file: 200 });
  vi.stubGlobal("fetch", async (u: any, i: any) => { s.fetches.push({ u: String(u), auth: i?.headers?.Authorization }); return new Response(new Uint8Array(3), { status: s.file }); });
});

const event = (data: any = {}, id = "d1") => ({ id, event_name: "email.inbound.received", payload: { data: {
  email_id: "e1", envelope: { from: "pat@example.test", to: ["residentservices@secure.sacseniorcarecrm.com"] },
  from: [{ name: "Pat", address: "Pat@example.test" }], to: [{ address: "residentservices@secure.sacseniorcarecrm.com" }], cc: [],
  subject: "Re: Hello", message_id: ["<m1>"], text_body: "private words", html_body: null, attachments: [], ...data } } });
const post = (ev: any, o: { secret?: string; ts?: number } = {}) => {
  const body = JSON.stringify(ev), ts = String(o.ts ?? Math.floor(Date.now() / 1000));
  return handler(new Request("https://x/f", { method: "POST", body, headers: {
    "x-paubox-timestamp": ts, "x-paubox-signature": createHmac("sha256", o.secret ?? SECRET).update(`${ts}.${body}`).digest("hex") } }));
};
const messages = () => s.rows.communication_message ?? [];

describe("paubox-inbound", () => {
  it("refuses a bad signature, an old call and a missing secret", async () => {
    expect((await post(event(), { secret: "other" })).status).toBe(401);
    expect((await post(event(), { ts: Math.floor(Date.now() / 1000) - 400 })).status).toBe(401);
    expect((await handler(new Request("https://x/f", { method: "POST", body: "{}" }))).status).toBe(401);
    env.PAUBOX_WEBHOOK_SECRET = undefined;
    expect((await post(event())).status).toBe(503);
    expect(messages()).toHaveLength(0);
  });

  it("files the email in the inbox of the same name, keeps the protected address, and logs no content", async () => {
    expect((await post(event())).status).toBe(200);
    expect(s.rows.communication_thread[0]).toMatchObject({ inbox_type: "team", department_key: "resident_services", normalized_subject: "hello", from_email: "pat@example.test" });
    expect(messages()[0]).toMatchObject({ to_email: "residentservices@secure.sacseniorcarecrm.com", from_name: "Pat", resend_email_id: "paubox:e1", body_text: "private words" });
    expect(JSON.stringify(s.rows.resend_inbound_webhook_log)).not.toMatch(/private words|Hello/);
  });

  it("joins the existing conversation", async () => {
    s.thread = { id: "t9", message_count: 2 };
    await post(event());
    expect(s.rows.communication_thread).toBeUndefined();
    expect(messages()[0].thread_id).toBe("t9");
    expect(s.updates[0].payload.message_count).toBe(3);
    expect(s.find).toMatchObject({ normalized_subject: "hello", from_email: "pat@example.test", department_key: "resident_services" });
  });

  it("a person's own address goes to that person; an unknown one to support; a hidden copy by the envelope", async () => {
    await post(event({ envelope: { to: ["pat@secure.sacseniorcarecrm.com"] }, to: [{ address: "x@example.test" }] }));
    expect(s.rows.communication_thread[0]).toMatchObject({ inbox_type: "personal", assigned_to: "u-pat" });
    await post(event({ email_id: "e2", envelope: { to: ["nobody@secure.sacseniorcarecrm.com"] }, to: [] }, "d2"));
    expect(s.rows.communication_thread[1]).toMatchObject({ inbox_type: "team", department_key: "support" });
  });

  it("the same delivery, or the same email under a new delivery, is filed once", async () => {
    await post(event());
    expect(await (await post(event())).json()).toMatchObject({ duplicate: true });
    s.filed = true;
    await post(event({}, "d2"));
    expect(messages()).toHaveLength(1);
  });

  it("a failed save answers 500 and lets the next try in", async () => {
    s.fail = "communication_message";
    expect((await post(event())).status).toBe(500);
    s.fail = null;
    expect((await post(event())).status).toBe(200);
    expect(messages()).toHaveLength(1);
  });

  it("copies files with the key sent to Paubox only, and retries when Paubox is down", async () => {
    const attachments = [
      { id: "a1", filename: "plan of care.pdf", content_type: "application/pdf", size: 3, download_url: "https://api.paubox.com/v1/f/a1" },
      { id: "a2", filename: "x.pdf", size: 3, download_url: "https://elsewhere.test/a2" },
    ];
    s.file = 503;
    expect((await post(event({ attachments }))).status).toBe(500);
    expect(messages()).toHaveLength(0);
    s.file = 200; s.fetches = [];
    expect((await post(event({ attachments }))).status).toBe(200);
    expect(s.fetches).toEqual([{ u: "https://api.paubox.com/v1/f/a1", auth: "Bearer pb" }]);
    expect(s.uploads.at(-1)).toMatchObject({ b: "communication-attachments", path: "inbound/paubox-e1/a1-plan_of_care.pdf" });
    expect(s.rows.communication_attachment.map((r: any) => r.download_status)).toEqual(["downloaded", "failed"]);
  });

  it("accepts the name Paubox's dashboard uses, and never answers OK to an email it cannot read", async () => {
    expect((await post({ ...event(), event_name: "email.received" })).status).toBe(200);
    expect(messages()).toHaveLength(1);
    expect((await post({ id: "q", event_name: "email.received", payload: {} })).status).toBe(422);
  });

  it("other events are ignored", async () => {
    expect(await (await post({ id: "z", event_name: "api_mail_log_delivered" })).json()).toMatchObject({ ignored: true });
  });
});

it("the inbox names match resend-inbound, and look-alike hosts are not Paubox", () => {
  const src = fs.readFileSync("supabase/functions/resend-inbound/index.ts", "utf8");
  const pairs = [...src.matchAll(/"(\w+)@inbox\.sacseniorcarecrm\.com": "(\w+)"/g)].map((m) => [m[1], m[2]]);
  expect(Object.fromEntries(pairs)).toEqual(DEPT_BY_LOCAL);
  for (const u of ["https://api.paubox.com.evil.test/a", "http://api.paubox.com/a", "https://evilpaubox.com/a", null]) expect(isPauboxUrl(u)).toBe(false);
});
