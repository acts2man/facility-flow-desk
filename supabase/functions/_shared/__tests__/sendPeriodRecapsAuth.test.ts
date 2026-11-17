// Who may call send-period-recaps, asserted without a deploy: the real
// index.ts handler driven end to end against a fake Supabase.
//
//   preview / queue → a signed-in user who can open /timesheets (the same rule
//                     and shared code as render-timesheet-pdf); no token, the
//                     anon key, an expired/forged token or the service-role key
//                     → 401; signed in without /timesheets → 403. Nothing is
//                     read before the gate.
//   queue           → sent_by is the verified user id; body.user_id is ignored.
//   drain           → unchanged: the cron token alone (the cron sends no login).

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";

const SERVICE = "service-role-key-xxxxxxxxxxxxxxxxxxxxxxxx";
const ANON = "anon-key-yyyyyyyyyyyyyyyyyyyyyyyyyyyy";
// index.ts reads the cron token from the CRON_TOKEN function secret. The test
// sets its own made-up value there; FAKE_CRON is the wrong-token case.
const CRON = "tsk_test_cron_token_for_this_suite_only_0";
const FAKE_CRON = "tsk_fake_not_the_real_token_000000000000";

type Login = { id: string; profile: Record<string, unknown>; fa: { assigned_role: string }[]; profileError?: boolean };
const L = (id: string, role: string | null, o: Record<string, unknown> = {}, x: Partial<Login> = {}): Login => ({
  id,
  profile: { email: `${id}@example.com`, role: "user", is_admin: false, is_active: true, tab_access: [], ...o },
  fa: role ? [{ assigned_role: role }] : [],
  ...x,
});
const USERS: Record<string, Login> = {
  "tok-troy": L("u-troy", "app_manager", { email: "troy@reputationguardians.net", role: "admin" }),
  "tok-hd": L("u-hd", "home_director", { tab_access: ["Workforce"] }),
  "tok-acct": L("u-acct", "accounting_manager", { tab_access: ["Facilities:care-homes"] }),
  "tok-caregiver": L("u-cg", "caregiver"),
  "tok-hd-notab": L("u-hd2", "home_director", { tab_access: ["Residents"] }),
  "tok-inactive-ed": L("u-ied", "executive_director", { is_active: false }),
  "tok-profile-error": L("u-err", "executive_director", {}, { profileError: true }),
};

// Data the service role sees. One caregiver at one LLC, both days approved.
let db: {
  queued: any[];
  sentAt: string | null;
  staff: Record<string, any>;
};
const log = {
  getUser: [] as string[],
  reads: [] as { client: string; table: string }[],
  upserts: [] as { table: string; rows: any[] }[],
  updates: [] as { table: string; patch: any; id: unknown }[],
  inserts: [] as string[],
  resend: [] as any[],
};

function fakeClient(key: string, opts?: any) {
  const auth = opts?.global?.headers?.Authorization ?? null;
  const token = auth ? String(auth).replace(/^Bearer /, "") : null;
  const who = key === SERVICE ? "service" : `caller:${token}`;
  const me = USERS[token ?? ""];

  const query = (table: string) => {
    const f: Record<string, unknown> = {};
    let patch: any = null;
    let headCount = false;
    const q: any = {
      select(_c: string, o?: any) { if (o?.head) headCount = true; log.reads.push({ client: who, table }); return q; },
      eq(k: string, v: unknown) { f[k] = v; if (patch) log.updates.push({ table, patch, id: f.id }); return q; },
      in() { return q; }, gte() { return q; }, lte() { return q; }, order() { return q; }, limit() { return q; },
      update(p: any) { patch = p; return q; },
      insert() { log.inserts.push(table); return Promise.resolve({ error: null }); },
      upsert(rows: any[]) { log.upserts.push({ table, rows }); return Promise.resolve({ error: null }); },
      maybeSingle: async () => {
        if (table === "user_profile") {
          if (me?.profileError) return { data: null, error: { message: "boom" } };
          return { data: Object.values(USERS).find((u) => u.id === f.id)?.profile ?? null, error: null };
        }
        if (table === "staff") return { data: db.staff[f.id as string] ?? null, error: null };
        if (table === "llc_sender") return { data: { display_name: "LLC One", domain_verified: true, is_active: true, from_address: "pay@llc.example", reply_to: null, brand_color: "#134C3F", doc_noun: "timesheet" }, error: null };
        if (table === "timesheet_recap") return { data: f.status === "sent" && db.sentAt ? { sent_at: db.sentAt } : null, error: null };
        if (table === "staff_role_assignment") return { data: { pay_rate: 170 }, error: null };
        return { data: null, error: null };
      },
      then(res: any, rej: any) {
        let out: any = { data: [], error: null };
        if (table === "functional_assignment") {
          out.data = Object.values(USERS).find((u) => u.profile.email === f.user_email)?.fa ?? [];
        } else if (table === "timesheet_recap") {
          out = headCount ? { count: db.queued.length, error: null } : { data: db.queued, error: null };
        } else if (table === "facility") out.data = [{ id: "f1", display_name: "Home 1", llc_id: "L1" }];
        else if (table === "timecard") out.data = [
          { id: "t1", staff_id: "s1", facility_id: "f1", work_date: "2026-10-01", status: "approved", clock_in: "2026-10-01T15:00:00Z", clock_out: "2026-10-02T15:00:00Z" },
          { id: "t2", staff_id: "s1", facility_id: "f1", work_date: "2026-10-02", status: "approved", clock_in: "2026-10-02T15:00:00Z", clock_out: "2026-10-03T15:00:00Z" },
        ];
        if (patch) out = { error: null };
        return Promise.resolve(out).then(res, rej);
      },
    };
    return q;
  };

  return {
    from: query,
    auth: {
      getUser: async (t: string) => {
        log.getUser.push(t);
        const u = USERS[t];
        return u ? { data: { user: { id: u.id } }, error: null } : { data: { user: null }, error: { message: "invalid JWT" } };
      },
    },
  };
}

vi.mock("npm:@supabase/supabase-js@2", () => ({ createClient: (_u: string, key: string, opts?: any) => fakeClient(key, opts) }));

let handler: (req: Request) => Promise<Response>;
const realFetch = globalThis.fetch;
const env: Record<string, string> = { SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: SERVICE, SUPABASE_ANON_KEY: ANON, RESEND_API_KEY: "re_test", CRON_TOKEN: CRON };
beforeAll(async () => {
  (globalThis as any).Deno = { env: { get: (k: string) => env[k] }, serve: (h: any) => { handler = h; } };
  await import("../../send-period-recaps/index.ts");
});
beforeEach(() => {
  for (const k of Object.keys(log)) (log as any)[k].length = 0;
  db = {
    queued: [],
    sentAt: null,
    staff: { s1: { first_name: "Ana", last_name: "Cruz", contact_email: "ana@example.com", pay_rate: 170, email_bounced_at: null, email_bounce_reason: null } },
  };
  globalThis.fetch = (async (_u: string, init: any) => {
    log.resend.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ id: "re_1" }), { status: 200 });
  }) as any;
});
afterEach(() => { globalThis.fetch = realFetch; });

const call = (body: unknown, token?: string) =>
  handler(new Request("https://x/functions/v1/send-period-recaps", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  }));
const PERIOD = { period_start: "2026-10-01", period_end: "2026-10-15", scope: "all" };
const PREVIEW = { action: "preview", ...PERIOD };
const QUEUE = { action: "queue", ...PERIOD };
const dataReads = () => log.reads.filter((r) => !["user_profile", "functional_assignment"].includes(r.table));

describe("send-period-recaps: preview / queue need a signed-in user", () => {
  for (const [label, tok] of [
    ["no login", undefined],
    ["the anon / publishable key", ANON],
    ["an expired or forged token", "eyJ.forged.token"],
    ["the service-role key (no bypass)", SERVICE],
  ] as const) {
    for (const body of [PREVIEW, QUEUE]) {
      it(`${label} → 401 on ${body.action}, nothing read or queued`, async () => {
        const res = await call(body, tok);
        expect(res.status).toBe(401);
        expect(await res.json()).toEqual({ ok: false, error: "unauthorized" });
        expect(log.reads).toEqual([]);
        expect(log.upserts).toEqual([]);
      });
    }
  }

  for (const [tok, label] of [
    ["tok-acct", "Accounting Manager (no /timesheets)"],
    ["tok-caregiver", "caregiver login"],
    ["tok-hd-notab", "Home Director without the Workforce grant"],
    ["tok-inactive-ed", "inactive Executive Director"],
    ["tok-profile-error", "profile lookup error (fails closed)"],
  ] as const) {
    it(`${label} → 403 on preview and queue, no timecard/staff read, nothing queued`, async () => {
      for (const body of [PREVIEW, QUEUE]) {
        const res = await call(body, tok);
        expect(res.status).toBe(403);
        expect(await res.json()).toEqual({ ok: false, error: "forbidden" });
      }
      expect(dataReads()).toEqual([]);
      expect(log.upserts).toEqual([]);
    });
  }

  it("the access lookup runs on the caller's own token, never the service role", async () => {
    await call(PREVIEW, "tok-hd");
    const acl = log.reads.filter((r) => r.table === "user_profile" || r.table === "functional_assignment");
    expect(acl.map((r) => `${r.client}/${r.table}`)).toEqual(["caller:tok-hd/user_profile", "caller:tok-hd/functional_assignment"]);
  });

  it("Troy (app_manager) previews → 200 with the ready list", async () => {
    const res = await call(PREVIEW, "tok-troy");
    expect(res.status).toBe(200);
    const b = await res.json();
    expect(b).toMatchObject({ ok: true, ready_count: 1, blocked_count: 0 });
    expect(b.ready[0]).toMatchObject({ staff_id: "s1", llc_id: "L1", days: 2 });
  });

  it("Troy queues → sent_by is his verified user id; body.user_id is ignored", async () => {
    const res = await call({ ...QUEUE, user_id: "someone-else" }, "tok-troy");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, queued: 1 });
    expect(log.upserts).toHaveLength(1);
    expect(log.upserts[0].rows).toEqual([
      { staff_id: "s1", llc_id: "L1", period_start: "2026-10-01", period_end: "2026-10-15", status: "queued", sent_by: "u-troy" },
    ]);
  });

  it("a Home Director with the Workforce grant may queue too (same rule as /timesheets)", async () => {
    const res = await call(QUEUE, "tok-hd");
    expect(res.status).toBe(200);
    expect(log.upserts[0].rows[0].sent_by).toBe("u-hd");
  });
});

describe("send-period-recaps: unknown or missing action → 400 before anything is read", () => {
  for (const [label, body] of [
    ["no action", PERIOD],
    ["an unknown action", { action: "nuke", ...PERIOD }],
    ["a non-string action", { action: ["preview"], ...PERIOD }],
    ["an empty body", {}],
  ] as const) {
    for (const tok of [undefined, "tok-troy"]) {
      it(`${label}, ${tok ? "signed in as Troy" : "no login"} → 400 unknown_action, no login check, no read`, async () => {
        const res = await call(body, tok);
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ ok: false, error: "unknown_action" });
        expect(log.getUser).toEqual([]);
        expect(log.reads).toEqual([]);
        expect(log.upserts).toEqual([]);
      });
    }
  }
});

describe("send-period-recaps: drain is unchanged (cron token, no login)", () => {
  it("cron token with no Authorization header and an empty queue → 200", async () => {
    const res = await call({ action: "drain", cron_token: CRON });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, sent: 0, remaining: 0 });
    expect(log.getUser).toEqual([]);
  });

  it("wrong or missing cron token → 401, even with a signed-in login", async () => {
    for (const [body, tok] of [[{ action: "drain" }, undefined], [{ action: "drain", cron_token: FAKE_CRON }, "tok-troy"]] as const) {
      const res = await call(body, tok);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ ok: false, error: "unauthorized" });
    }
    expect(log.reads).toEqual([]);
  });

  it("no CRON_TOKEN secret → drain refused with 500, nothing read; a token in the body never matches", async () => {
    delete env.CRON_TOKEN;
    try {
      for (const body of [{ action: "drain" }, { action: "drain", cron_token: "" }, { action: "drain", cron_token: CRON }]) {
        const res = await call(body);
        expect(res.status).toBe(500);
        expect(await res.json()).toEqual({ ok: false, error: "server_misconfigured_no_cron_token" });
      }
      expect(log.reads).toEqual([]);
    } finally {
      env.CRON_TOKEN = CRON;
    }
  });

  it("the token is not written into index.ts", () => {
    const src = readFileSync(new URL("../../send-period-recaps/index.ts", import.meta.url), "utf8");
    expect(src).toContain('Deno.env.get("CRON_TOKEN")');
    expect(src).not.toMatch(/tsk_[0-9a-f]{8,}/);
  });

  it("cron drain sends a queued recap and marks it sent", async () => {
    db.queued = [{ id: "r1", staff_id: "s1", llc_id: "L1", period_start: "2026-10-01", period_end: "2026-10-15" }];
    const res = await call({ action: "drain", cron_token: CRON });
    expect(res.status).toBe(200);
    expect((await res.json()).sent).toBe(1);
    expect(log.resend).toHaveLength(1);
    expect(log.resend[0].to).toEqual(["ana@example.com"]);
    expect(log.updates.find((u) => u.id === "r1")?.patch).toMatchObject({ status: "sent", resend_id: "re_1", days_count: 2 });
    expect(log.getUser).toEqual([]);
  });

  // The repo's bounced-address guard (not in live v36 — see the PR). Pinned so
  // its behaviour is visible; whether it goes live is a separate decision.
  it("repo guard: a bouncing address is marked failed at drain, no email sent", async () => {
    db.queued = [{ id: "r1", staff_id: "s1", llc_id: "L1", period_start: "2026-10-01", period_end: "2026-10-15" }];
    db.staff.s1.email_bounced_at = "2026-10-05T00:00:00Z";
    const res = await call({ action: "drain", cron_token: CRON });
    expect(res.status).toBe(200);
    expect((await res.json()).sent).toBe(0);
    expect(log.resend).toEqual([]);
    expect(log.updates.find((u) => u.id === "r1")?.patch).toEqual({ status: "failed", error: "email bouncing — fix the address on their staff profile" });
  });

  it("repo guard: preview lists a bouncing address as blocked, not ready", async () => {
    db.staff.s1.email_bounced_at = "2026-10-05T00:00:00Z";
    db.staff.s1.email_bounce_reason = "mailbox does not exist";
    const b = await (await call(PREVIEW, "tok-troy")).json();
    expect(b.ready_count).toBe(0);
    expect(b.blocked[0].reason).toBe("email bouncing (mailbox does not exist) — fix the address on their profile");
  });
});
