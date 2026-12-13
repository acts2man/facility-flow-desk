// The REAL resend-inbound handler against a fake Supabase: signature, tolerance, replay ledger, and hostile From addresses.
// Secrets and addresses below are made up.
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { createHmac } from "node:crypto";

const KEY = Buffer.from("unit-test-signing-key-0123456789abcdef");
const SECRET = "whsec_" + KEY.toString("base64");

const state = {
  seen: new Set<string>(),
  meta: new Map<string, { first_seen_at: string; completed_at: string | null }>(),
  ledgerDown: false,
  rpcCalls: [] as any[],
  rpcFail: false,
  filters: [] as { table: string; op: string; col: string; val: unknown }[],
  orCalls: 0,
  threadInserts: 0,
  messageInserts: 0,
  workforceThread: null as any,
  clock: () => Date.now(),
  noSender: false,
};

const fake = () => ({
  rpc: async (_fn: string, args: any) => {
    state.rpcCalls.push(args);
    return state.rpcFail ? { data: null, error: { message: "boom" } } : { data: { ok: true }, error: null };
  },
  storage: { from: () => ({ upload: async () => ({ error: null }) }) },
  from: (table: string) => {
    let mode: "select" | "insert" | "delete" | "update" = "select";
    let payload: any = null;
    const conds: Record<string, unknown> = {};
    const q: any = {
      select: () => q,
      is: (c: string, v: unknown) => { conds["is:" + c] = v; return q; },
      insert: (row: any) => {
        mode = "insert"; payload = row;
        if (table === "communication_thread") state.threadInserts++;
        if (table === "communication_message") state.messageInserts++;
        return q;
      },
      delete: () => { mode = "delete"; return q; },
      update: (row: any) => { mode = "update"; payload = row; return q; },
      eq: (c: string, v: unknown) => { conds[c] = v; state.filters.push({ table, op: "eq", col: c, val: v }); if (mode === "delete" && table === "resend_webhook_seen") state.seen.delete(String(v)); return q; },
      lt: () => q,
      or: () => { state.orCalls++; return q; },
      ilike: (c: string, v: unknown) => { state.filters.push({ table, op: "ilike", col: c, val: v }); return q; },
      order: () => q, limit: () => q,
      single: async () => ({ data: { id: "new-thread" }, error: null }),
      maybeSingle: async () => {
        if (table === "resend_webhook_seen") return { data: state.meta.get(String(conds.svix_id)) ?? null, error: null };
        if (table === "llc_sender") return { data: state.noSender ? null : { llc_id: "llc-1" }, error: null };
        if (table === "communication_thread") return { data: state.workforceThread, error: null };
        return { data: null, error: null };
      },
      then: (res: any) => {
        if (mode === "insert" && table === "resend_webhook_seen") {
          if (state.ledgerDown) return res({ data: null, error: { code: "42P01", message: "relation does not exist" } });
          if (state.seen.has(payload.svix_id)) return res({ data: null, error: { code: "23505", message: "dup" } });
          state.seen.add(payload.svix_id);
          state.meta.set(payload.svix_id, { first_seen_at: new Date(state.clock()).toISOString(), completed_at: null });
        }
        if (mode === "update" && table === "resend_webhook_seen") {
          const row = state.meta.get(String(conds.svix_id));
          const ok = !!row && (!("is:completed_at" in conds) || row.completed_at === null)
            && (conds.first_seen_at === undefined || row.first_seen_at === conds.first_seen_at);
          if (ok) { Object.assign(row!, payload); return res({ data: [{ svix_id: conds.svix_id }], error: null }); }
          return res({ data: [], error: null });
        }
        return res({ data: null, error: null });
      },
    };
    // insert(...).select().single() chains through q as well
    return q;
  },
});
vi.mock("npm:@supabase/supabase-js@2", () => ({ createClient: () => fake() }));

const env: Record<string, string | undefined> = {};
let handler: (req: Request) => Promise<Response>;
beforeAll(async () => {
  (globalThis as any).Deno = { env: { get: (k: string) => env[k] }, serve: (h: any) => { handler = h; } };
  await import("../../resend-inbound/index.ts");
});
beforeEach(() => {
  Object.assign(env, { SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "svc", RESEND_API_KEY: undefined, RESEND_WEBHOOK_SECRET: SECRET });
  state.noSender = false; state.clock = () => Date.now(); state.meta.clear(); state.seen.clear(); state.ledgerDown = false; state.rpcCalls = []; state.rpcFail = false; state.filters = [];
  state.orCalls = 0; state.threadInserts = 0; state.messageInserts = 0; state.workforceThread = null;
});

const now = () => Math.floor(Date.now() / 1000);
function signed(body: unknown, over: { id?: string; ts?: number; secretKey?: Buffer } = {}) {
  const raw = JSON.stringify(body);
  const id = over.id ?? "msg_a", ts = over.ts ?? now();
  const sig = "v1," + createHmac("sha256", over.secretKey ?? KEY).update(`${id}.${ts}.${raw}`).digest("base64");
  return new Request("https://x/functions/v1/resend-inbound", {
    method: "POST", body: raw,
    headers: { "svix-id": id, "svix-timestamp": String(ts), "svix-signature": sig, "Content-Type": "application/json" },
  });
}
const bounce = { type: "email.bounced", created_at: "2026-12-12T10:00:00Z", data: { email_id: "e1", to: ["one@example.org"], bounce: { type: "Permanent" } } };
const received = (from: string, to = ["workforce@example.org"]) => ({ type: "email.received", data: { email_id: "e2", from, to, subject: "Re: hi", text: "t" } });

describe("signature gate", () => {
  it("no signature at all: 401, nothing processed", async () => {
    const r = await handler(new Request("https://x", { method: "POST", body: JSON.stringify(bounce) }));
    expect(r.status).toBe(401);
    expect(state.rpcCalls).toHaveLength(0);
    expect(state.seen.size).toBe(0);
  });
  it("secret unset: 503, never an open door", async () => {
    env.RESEND_WEBHOOK_SECRET = undefined;
    expect((await handler(signed(bounce))).status).toBe(503);
  });
  it("wrong key: 401", async () => {
    expect((await handler(signed(bounce, { secretKey: Buffer.from("not-the-key-not-the-key-not-the-key") }))).status).toBe(401);
    expect(state.rpcCalls).toHaveLength(0);
  });
  it("valid signature but a 10-minute-old timestamp (a captured request): 401", async () => {
    expect((await handler(signed(bounce, { ts: now() - 600 }))).status).toBe(401);
    expect(state.rpcCalls).toHaveLength(0);
  });
});

describe("replay ledger", () => {
  it("processes a delivery event once; the same svix-id again is acknowledged and NOT processed", async () => {
    const first = await handler(signed(bounce));
    expect(first.status).toBe(200);
    expect(state.rpcCalls).toHaveLength(1);
    const again = await handler(signed(bounce));
    expect(again.status).toBe(200);
    expect((await again.json()).duplicate).toBe(true);
    expect(state.rpcCalls).toHaveLength(1);
  });
  it("a different svix-id is a different event", async () => {
    await handler(signed(bounce, { id: "msg_a" }));
    await handler(signed(bounce, { id: "msg_b" }));
    expect(state.rpcCalls).toHaveLength(2);
  });
  it("a FAILED attempt releases its claim so Svix's retry (same id) is processed", async () => {
    state.rpcFail = true;
    expect((await handler(signed(bounce))).status).toBe(500);
    expect(state.seen.size).toBe(0);
    state.rpcFail = false;
    expect((await handler(signed(bounce))).status).toBe(200);
    expect(state.rpcCalls).toHaveLength(2);
  });
  it("ledger unavailable: 503 and NOTHING is processed (fails closed, Svix retries)", async () => {
    state.ledgerDown = true;
    expect((await handler(signed(bounce))).status).toBe(503);
    expect((await handler(signed(received("a@b.org")))).status).toBe(503);
    expect(state.rpcCalls).toHaveLength(0);
    expect(state.messageInserts).toBe(0);
  });
  it("an event type the function ignores is not claimed", async () => {
    const r = await handler(signed({ type: "email.delivered", data: {} }));
    expect((await r.json()).ignored).toBe("email.delivered");
    expect(state.seen.size).toBe(0);
  });
  it("a replayed inbound email creates no second message", async () => {
    await handler(signed(received("sender@example.org")));
    const m1 = state.messageInserts;
    expect(m1).toBe(1);
    await handler(signed(received("sender@example.org")));
    expect(state.messageInserts).toBe(m1);
  });
});

describe("a run that died does not lose the email", () => {
  it("finished runs are marked completed", async () => {
    await handler(signed(received("sender@example.org")));
    expect(state.meta.get("msg_a")?.completed_at).toBeTruthy();
  });
  it("an UNFINISHED claim younger than 3 minutes is still a duplicate (the first run may still be going)", async () => {
    state.seen.add("msg_a"); state.meta.set("msg_a", { first_seen_at: new Date().toISOString(), completed_at: null });
    const r = await handler(signed(received("sender@example.org")));
    expect((await r.json()).duplicate).toBe(true);
    expect(state.messageInserts).toBe(0);
  });
  it("an UNFINISHED claim older than 3 minutes (the worker died) is taken over and processed", async () => {
    state.seen.add("msg_a"); state.meta.set("msg_a", { first_seen_at: new Date(Date.now() - 4 * 60 * 1000).toISOString(), completed_at: null });
    const r = await handler(signed(received("sender@example.org")));
    expect((await r.json()).ok).toBe(true);
    expect(state.messageInserts).toBe(1);
    expect(state.meta.get("msg_a")?.completed_at).toBeTruthy();
  });
  it("a COMPLETED claim is never retaken, however old", async () => {
    state.seen.add("msg_a"); state.meta.set("msg_a", { first_seen_at: new Date(Date.now() - 3600 * 1000).toISOString(), completed_at: new Date().toISOString() });
    const r = await handler(signed(received("sender@example.org")));
    expect((await r.json()).duplicate).toBe(true);
    expect(state.messageInserts).toBe(0);
  });
});

describe("hostile From address on the workforce path", () => {
  it("`*` (an unescapable PostgREST wildcard) is never searched: a new thread is opened", async () => {
    await handler(signed(received("Evil <*@gmail.com>")));
    expect(state.filters.filter((f) => f.table === "communication_thread" && f.op === "ilike")).toHaveLength(0);
    expect(state.threadInserts).toBe(1);
  });
  it("To addresses: `*` is never searched and % / _ are escaped in the llc_sender and user_profile lookups", async () => {
    state.noSender = true; // so the user_profile lookup is reached too
    await handler(signed(received("sender@example.org", ["*@inbox.example.org"]), { id: "t1" }));
    await handler(signed(received("sender@example.org", ["a_b%c@inbox.example.org"]), { id: "t2" }));
    const to = state.filters.filter((f) => (f.table === "llc_sender" || f.table === "user_profile") && f.op === "ilike").map((f) => `${f.table}:${f.val}`);
    expect(to.some((v) => v.includes("*"))).toBe(false);
    expect(to).toContain("llc_sender:a\\_b\\%c@inbox.example.org");
    expect(to).toContain("user_profile:a\\_b\\%c@inbox.example.org");
  });
  const hostile = ["x@b.org,thread_id.not.is.null", "x),(id.not.is.null@b.org", "%@b.org", "a b@c.org"];
  it("never builds an .or() filter from the address", async () => {
    let n = 0;
    for (const f of hostile) await handler(signed(received(`Evil <${f}>`), { id: `h${n++}` }));
    expect(state.orCalls).toBe(0);
  });
  it("a malformed address searches no thread (a new thread is opened instead)", async () => {
    await handler(signed(received("Evil <a b@c.org>")));
    expect(state.filters.filter((f) => f.table === "communication_thread" && f.op === "ilike")).toHaveLength(0);
    expect(state.threadInserts).toBe(1);
  });
  it("a well-formed address is searched literally: % and _ are escaped", async () => {
    await handler(signed(received("A_B%C <a_b%c@example.org>")));
    const pats = state.filters.filter((f) => f.table === "communication_thread" && f.op === "ilike").map((f) => f.val);
    expect(pats).toEqual(["a\\_b\\%c@example.org", "a\\_b\\%c@example.org"]);
  });
});
