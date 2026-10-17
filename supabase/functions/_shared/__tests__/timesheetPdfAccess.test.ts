// Who may call render-timesheet-pdf, asserted without a deploy: the pure gate
// (identifyCaller / authorizeRender), then the real index.ts handler driven
// end to end against a fake Supabase so the wiring is proven too — the 401,
// the 'period' rule (owner decision 2026-10-17: anyone who can open
// /timesheets, rates included; everyone else 403), and the 'daily' read going
// through the caller's token. canOpenTimesheetsPage itself is checked against
// the client's canAccess in src/lib/__tests__/timesheetsPeriodPdfGate.test.js.

import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { authorizeRender, identifyCaller, type Caller } from "../timesheetPdfAccess.ts";

const SERVICE = "service-role-key-xxxxxxxxxxxxxxxxxxxxxxxx";
const ANON = "anon-key-yyyyyyyyyyyyyyyyyyyyyyyyyyyy";
const USER: Caller = { ok: true, kind: "user", token: "u-token", userId: "u1" };
const SVC: Caller = { ok: true, kind: "service", token: SERVICE };
const never = async () => { throw new Error("must not be called"); };

describe("identifyCaller", () => {
  const getUser = async (t: string) => (t === "good" ? { id: "u1" } : null);

  it("401 with no Authorization header", async () => {
    expect(await identifyCaller({ authHeader: null, serviceKey: SERVICE, getUser })).toEqual({ ok: false, status: 401, error: "unauthorized" });
    expect(await identifyCaller({ authHeader: "", serviceKey: SERVICE, getUser })).toMatchObject({ ok: false, status: 401 });
    expect(await identifyCaller({ authHeader: "Basic abc", serviceKey: SERVICE, getUser })).toMatchObject({ ok: false, status: 401 });
  });
  it("401 for the anon key (not a signed-in user)", async () => {
    expect(await identifyCaller({ authHeader: `Bearer ${ANON}`, serviceKey: SERVICE, getUser })).toMatchObject({ ok: false, status: 401 });
  });
  it("401 when the auth lookup throws", async () => {
    expect(await identifyCaller({ authHeader: "Bearer good", serviceKey: SERVICE, getUser: never })).toMatchObject({ ok: false, status: 401 });
  });
  it("accepts the service-role key without an auth lookup", async () => {
    expect(await identifyCaller({ authHeader: `Bearer ${SERVICE}`, serviceKey: SERVICE, getUser: never })).toEqual({ ok: true, kind: "service", token: SERVICE });
  });
  it("an unset service key never matches", async () => {
    expect(await identifyCaller({ authHeader: "Bearer x", serviceKey: "", getUser })).toMatchObject({ ok: false, status: 401 });
  });
  it("resolves a signed-in user", async () => {
    expect(await identifyCaller({ authHeader: "Bearer good", serviceKey: SERVICE, getUser })).toEqual({ ok: true, kind: "user", token: "good", userId: "u1" });
  });
});

describe("authorizeRender", () => {
  it("period: 403 unless the caller can open /timesheets", async () => {
    const r = (v: () => Promise<boolean>) => authorizeRender({ caller: USER, type: "period", canOpenTimesheets: v, readTimecard: never });
    expect(await r(async () => false)).toEqual({ ok: false, status: 403, error: "forbidden" });
    expect(await r(never)).toMatchObject({ ok: false, status: 403 }); // error fails closed
    expect(await r(async () => true)).toEqual({ ok: true });
  });
  it("daily: hands back the row the caller could read, 404 otherwise", async () => {
    const row = { id: "tc1" };
    const r = (read: (id: string) => Promise<unknown>, id: unknown = "tc1") =>
      authorizeRender({ caller: USER, type: "daily", timecardId: id, canOpenTimesheets: never, readTimecard: read as any });
    expect(await r(async () => row)).toEqual({ ok: true, timecard: row });
    expect(await r(async () => null)).toEqual({ ok: false, status: 404, error: "timecard_not_found" });
    expect(await r(never)).toMatchObject({ ok: false, status: 404 });
    expect(await r(async () => row, null)).toMatchObject({ ok: false, status: 400 });
  });
  it("service role is allowed both types without lookups", async () => {
    expect(await authorizeRender({ caller: SVC, type: "period", canOpenTimesheets: never, readTimecard: never })).toEqual({ ok: true });
    expect(await authorizeRender({ caller: SVC, type: "daily", timecardId: "x", canOpenTimesheets: never, readTimecard: never })).toEqual({ ok: true });
  });
  it("unknown type is 400", async () => {
    expect(await authorizeRender({ caller: USER, type: "x", canOpenTimesheets: never, readTimecard: never })).toMatchObject({ ok: false, status: 400 });
  });
});

// ── The real handler, end to end against a fake Supabase ─────────────────────

// Logins by session token: their user_profile row and functional_assignment
// rows, as the caller's own client would read them. Shapes match live data
// read on 2026-10-17 (e.g. the Home Director's access comes from a "Workforce"
// tab grant, not from the role).
type Login = { id: string; profile: Record<string, unknown> | null; fa: { assigned_role: string }[]; profileError?: boolean; canRead: string[] };
const L = (id: string, role: string | null, o: Record<string, unknown> = {}, x: Partial<Login> = {}): Login => ({
  id,
  profile: { email: `${id}@example.com`, role: "user", is_admin: false, is_active: true, tab_access: [], ...o },
  fa: role ? [{ assigned_role: role }] : [],
  canRead: ["tc-ok"],
  ...x,
});
const USERS: Record<string, Login> = {
  "tok-ed": L("u-ed", "executive_director", { role: "admin" }),
  "tok-teamlead": L("u-tl", "compliance_manager", { tab_access: ["Communications", "Documents", "Workforce"] }),
  "tok-hd": L("u-hd", "home_director", { tab_access: ["Placement", "Residents", "Workforce"] }),
  "tok-hd-notab": L("u-hd2", "home_director", { tab_access: ["Residents"] }),
  "tok-acct": L("u-acct", "accounting_manager", { tab_access: ["Facilities:care-homes"] }),
  "tok-caregiver": L("u-cg", "caregiver"),
  "tok-inactive-ed": L("u-ied", "executive_director", { is_active: false }),
  "tok-profile-error": L("u-err", "executive_director", {}, { profileError: true }),
  "tok-approver": L("u-ap", "home_director", { tab_access: ["Workforce:timecard-approval"] }),
  "tok-admin-norow": L("u-adm", null, { role: "admin" }),
  "tok-isadmin-norow": L("u-isa", null, { is_admin: true }),
};
const TIMECARDS: Record<string, any> = {
  "tc-ok": { id: "tc-ok", staff_id: "s1", facility_id: "f1", work_date: "2026-10-01", clock_in: "2026-10-01T15:00:00Z", clock_out: "2026-10-02T15:00:00Z", signature_name: "A B", signed_at: "2026-10-02T15:00:00Z", entry_source: "link" },
  "tc-hidden": { id: "tc-hidden", staff_id: "s2", facility_id: "f1", work_date: "2026-10-01" },
};

const log = {
  clients: [] as { key: string; auth: string | null }[],
  reads: [] as { client: string; table: string; cols: string }[],
  rpcs: [] as { client: string; fn: string }[],
  uploads: [] as string[],
  updates: [] as string[],
};

function fakeClient(key: string, opts?: any) {
  const auth = opts?.global?.headers?.Authorization ?? null;
  const token = auth ? String(auth).replace(/^Bearer /, "") : null;
  const who = key === SERVICE ? "service" : `caller:${token}`;
  log.clients.push({ key, auth });
  const me = USERS[token ?? ""];

  const query = (table: string) => {
    const f: Record<string, unknown> = {};
    const q: any = {
      select(c: string) { log.reads.push({ client: who, table, cols: c }); return q; },
      eq(k: string, v: unknown) { f[k] = v; return q; },
      in() { return q; }, gte() { return q; }, lte() { return q; },
      update() { log.updates.push(table); return q; },
      maybeSingle: async () => {
        if (table === "user_profile") {
          if (me?.profileError) return { data: null, error: { message: "boom" } };
          const u = Object.values(USERS).find((x) => x.id === f.id);
          return { data: u?.profile ?? null, error: null };
        }
        if (table === "timecard") {
          const row = TIMECARDS[f.id as string] ?? null;
          if (who === "service") return { data: row, error: null };
          return { data: me && row && me.canRead.includes(row.id) ? row : null, error: null };
        }
        if (table === "staff") return { data: { first_name: "A", last_name: "B", pay_rate: 170 }, error: null };
        if (table === "facility") return { data: { display_name: "Home", llc_id: "L1" }, error: null };
        if (table === "llc_sender") return { data: { display_name: "LLC", brand_color: "#134C3F", doc_noun: "timesheet" }, error: null };
        if (table === "staff_role_assignment") return { data: { pay_rate: 170 }, error: null };
        return { data: null, error: null };
      },
      then(res: any, rej: any) {
        // Awaited list reads.
        let data: unknown[] = [];
        if (table === "functional_assignment") {
          const u = Object.values(USERS).find((x) => (x.profile as any)?.email === f.user_email);
          data = u?.fa ?? [];
        } else if (table === "facility") data = [{ id: "f1", display_name: "Home" }];
        else if (table === "timecard") data = [{ ...TIMECARDS["tc-ok"] }];
        return Promise.resolve({ data, error: null }).then(res, rej);
      },
    };
    return q;
  };

  return {
    from: query,
    rpc: async (fn: string) => { log.rpcs.push({ client: who, fn }); return { data: null, error: { message: "no rpc expected" } }; },
    auth: {
      getUser: async (t: string) => {
        const u = USERS[t];
        return u ? { data: { user: { id: u.id } }, error: null } : { data: { user: null }, error: { message: "invalid" } };
      },
    },
    storage: {
      from: () => ({
        upload: async (path: string) => { log.uploads.push(path); return { error: null }; },
        createSignedUrl: async (path: string) => ({ data: { signedUrl: `https://signed/${path}` } }),
      }),
    },
  };
}

vi.mock("npm:@supabase/supabase-js@2", () => ({ createClient: (_u: string, key: string, opts?: any) => fakeClient(key, opts) }));
vi.mock("npm:jspdf@2.5.1", () => ({
  jsPDF: class {
    constructor() { return new Proxy(this, { get: (t: any, p) => (p in t ? t[p] : p === "output" ? (k: string) => (k === "arraybuffer" ? new ArrayBuffer(4) : "data:application/pdf;base64,AAAA") : p === "splitTextToSize" ? (s: string) => [s] : () => undefined) }); }
  },
}));
vi.mock("npm:jspdf-autotable@3.8.2", () => ({ default: () => undefined }));

let handler: (req: Request) => Promise<Response>;
beforeAll(async () => {
  const env: Record<string, string> = { SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: SERVICE, SUPABASE_ANON_KEY: ANON };
  (globalThis as any).Deno = { env: { get: (k: string) => env[k] }, serve: (h: any) => { handler = h; } };
  await import("../../render-timesheet-pdf/index.ts");
});
beforeEach(() => { for (const k of Object.keys(log)) (log as any)[k].length = 0; });

const call = (body: unknown, token?: string) =>
  handler(new Request("https://x/functions/v1/render-timesheet-pdf", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  }));
const PERIOD = { type: "period", staff_id: "s1", llc_id: "L1", period_start: "2026-10-01", period_end: "2026-10-15" };
const noMoneyRead = () => log.reads.filter((r) => r.table === "staff" || r.table === "staff_role_assignment");

describe("render-timesheet-pdf handler", () => {
  it("anon key / no token → 401, nothing read or written", async () => {
    for (const tok of [undefined, ANON]) {
      const res = await call(PERIOD, tok);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ ok: false, error: "unauthorized" });
    }
    expect((await call({ type: "daily", timecard_id: "tc-ok" }, ANON)).status).toBe(401);
    expect(log.reads).toEqual([]);
    expect(log.uploads).toEqual([]);
  });

  for (const [tok, label] of [["tok-ed", "Executive Director"], ["tok-teamlead", "Team Lead"], ["tok-hd", "Home Director with the Workforce grant"], ["tok-admin-norow", "platform admin (role 'admin') with no assignment row"]] as const) {
    it(`${label} (can open /timesheets) gets the period PDF with rates`, async () => {
      const res = await call(PERIOD, tok);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.ok).toBe(true);
      expect(body.total).toBe(170);
      // The access lookup used the caller's own client, never the service role.
      const acl = log.reads.filter((r) => r.table === "user_profile" || r.table === "functional_assignment");
      expect(acl.map((r) => `${r.client}/${r.table}`)).toEqual([`caller:${tok}/user_profile`, `caller:${tok}/functional_assignment`]);
      expect(log.clients).toContainEqual({ key: ANON, auth: `Bearer ${tok}` });
      expect(log.rpcs).toEqual([]);
    });
  }

  for (const [tok, label] of [
    ["tok-acct", "Accounting Manager (no /timesheets)"],
    ["tok-caregiver", "caregiver login (no /timesheets)"],
    ["tok-hd-notab", "Home Director without the Workforce grant"],
    ["tok-inactive-ed", "inactive Executive Director"],
    ["tok-profile-error", "profile lookup error (fails closed)"],
    ["tok-isadmin-norow", "is_admin true but role not 'admin', no assignment row (client: Pending Access)"],
  ] as const) {
    it(`${label} → 403 on period, no pay read, no file`, async () => {
      const res = await call(PERIOD, tok);
      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body).toEqual({ ok: false, error: "forbidden" });
      expect(noMoneyRead()).toEqual([]);
      expect(log.uploads).toEqual([]);
      expect(log.updates).toEqual([]);
    });
  }

  it("daily: a timecard the caller can read → 200, read with their token, no access lookup", async () => {
    const res = await call({ type: "daily", timecard_id: "tc-ok" }, "tok-approver");
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
    expect(log.reads.filter((r) => r.table === "timecard").map((r) => r.client)).toEqual(["caller:tok-approver"]);
    expect(log.reads.filter((r) => r.table === "user_profile")).toEqual([]);
  });

  it("daily: a timecard the caller cannot read → 404, no file", async () => {
    const res = await call({ type: "daily", timecard_id: "tc-hidden" }, "tok-approver");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: "timecard_not_found" });
    expect(log.uploads).toEqual([]);
    expect(log.updates).toEqual([]);
  });

  it("service-role caller is still allowed (future server callers)", async () => {
    const res = await call(PERIOD, SERVICE);
    expect(res.status).toBe(200);
    expect(log.reads.filter((r) => r.table === "user_profile")).toEqual([]);
  });
});
