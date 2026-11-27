// Who may call issue-timesheet-links on the signed-in path. Pure rule first, then the real index.ts
// handler against a fake Supabase: a refused caller gets 403 and NOTHING is read with the service role;
// the cron token path and the allowed seats are unchanged.

import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import {
  canIssueTimesheetLinks, canOpenSchedulingPage, canOpenTimesheetsButtonPage, canOpenTimecardApprovalPage,
} from "../timesheetLinkAccess.ts";

const active = (o: Record<string, unknown> = {}) => ({ email: "x@example.com", role: "user", is_admin: false, is_active: true, tab_access: [] as unknown, ...o });
const row = (r: string | null) => (r ? [{ assigned_role: r }] : []);

describe("canIssueTimesheetLinks (pure)", () => {
  it("Scheduling-board seats: the four blanket roles and the Workforce / Workforce:scheduling grants", () => {
    for (const r of ["executive_director", "office_manager", "compliance_manager", "app_manager"]) {
      expect(canOpenSchedulingPage(active(), row(r)), r).toBe(true);
      expect(canIssueTimesheetLinks(active(), row(r), false), r).toBe(true);
    }
    for (const t of ["Workforce", "Workforce:scheduling"]) {
      expect(canIssueTimesheetLinks(active({ tab_access: [t] }), row("home_director"), false), t).toBe(true);
    }
    expect(canIssueTimesheetLinks(active({ role: "admin" }), [], false)).toBe(true); // platform admin, no role row
  });
  it("seats that can NOT use it", () => {
    for (const r of ["caregiver", "care_home_staff", "home_admin", "home_director", "accounting_manager", "resident_services_coordinator", "placement_agent", "it_department", "made_up_role"]) {
      expect(canIssueTimesheetLinks(active(), row(r), false), r).toBe(false);
      // correction links are the one extra door, and it is only the Home Director's
      expect(canIssueTimesheetLinks(active(), row(r), true), r).toBe(r === "home_director");
    }
    expect(canIssueTimesheetLinks(active({ tab_access: ["Residents", "Placement", "Documents"] }), row("placement_agent"), false)).toBe(false);
    expect(canIssueTimesheetLinks(active({ is_admin: true }), [], false)).toBe(false); // is_admin alone is not a seat
  });
  it("Timesheets-page button: Workforce:timesheets grant works for send and re-issue", () => {
    const p = active({ tab_access: ["Workforce:timesheets"] });
    expect(canOpenSchedulingPage(p, row("home_director"))).toBe(false);
    expect(canOpenTimesheetsButtonPage(p, row("home_director"))).toBe(true);
    expect(canIssueTimesheetLinks(p, row("home_director"), false)).toBe(true);
    expect(canIssueTimesheetLinks(p, row("home_director"), true)).toBe(true);
  });
  it("correction links only: the Timecard Approval seats (Home Director) - never plain sends", () => {
    expect(canOpenTimecardApprovalPage(active(), row("home_director"))).toBe(true);
    expect(canOpenTimecardApprovalPage(active(), row("care_home_director"))).toBe(true);
    expect(canIssueTimesheetLinks(active(), row("home_director"), true)).toBe(true);
    expect(canIssueTimesheetLinks(active(), row("home_director"), false)).toBe(false);
    expect(canIssueTimesheetLinks(active({ tab_access: ["Workforce:timecard-approval"] }), row("accounting_manager"), true)).toBe(true);
    expect(canIssueTimesheetLinks(active({ tab_access: ["Workforce:timecard-approval"] }), row("accounting_manager"), false)).toBe(false);
    expect(canIssueTimesheetLinks(active(), row("caregiver"), true)).toBe(false);
    expect(canIssueTimesheetLinks(active(), row("placement_agent"), true)).toBe(false);
  });
  it("inactive logins are refused (Troy excepted), and odd input fails closed", () => {
    expect(canIssueTimesheetLinks(active({ is_active: false }), row("executive_director"), false)).toBe(false);
    expect(canIssueTimesheetLinks(active({ is_active: false, email: "troy@reputationguardians.net" }), row("app_manager"), false)).toBe(true);
    expect(canIssueTimesheetLinks(null, [], false)).toBe(false);
    expect(canIssueTimesheetLinks(active(), null, false)).toBe(false);
    expect(canIssueTimesheetLinks(active(), [{ assigned_role: "app_manager" }, { assigned_role: "caregiver" }], false)).toBe(false);
    expect(canIssueTimesheetLinks(active({ tab_access: "Workforce" }), row("home_director"), false)).toBe(false);
    expect(canIssueTimesheetLinks(active(), row("home_director"), "yes" as unknown as boolean)).toBe(false);
  });
});

// ── The real handler ────────────────────────────────────────────────────────────

const CRON = "cron-token-zzzzzzzzzzzzzzzzzzzzzz";
const SERVICE = "service-role-key-xxxxxxxxxxxxxxxx";
type Login = { id: string; profile: Record<string, unknown> | null; fa: { assigned_role: string }[]; profileError?: boolean };
const L = (id: string, role: string | null, o: Record<string, unknown> = {}, x: Partial<Login> = {}): Login =>
  ({ id, profile: active({ email: `${id}@example.com`, ...o }), fa: row(role), ...x });
const USERS: Record<string, Login> = {
  "tok-ed": L("u-ed", "executive_director"),
  "tok-sched-grant": L("u-sg", "home_director", { tab_access: ["Workforce:scheduling"] }),
  "tok-ts-grant": L("u-tg", "home_director", { tab_access: ["Workforce:timesheets"] }),
  "tok-hd": L("u-hd", "home_director"),
  "tok-caregiver": L("u-cg", "caregiver"),
  "tok-placement": L("u-pl", "placement_agent", { tab_access: ["Placement"] }),
  "tok-acct": L("u-ac", "accounting_manager"),
  "tok-inactive": L("u-in", "executive_director", { is_active: false }),
  "tok-profile-error": L("u-pe", "executive_director", {}, { profileError: true }),
};
const log = { serviceReads: [] as string[], callerReads: [] as string[], emails: 0 };

function fakeClient(key: string, opts?: any) {
  const auth = opts?.global?.headers?.Authorization ?? null;
  const token = auth ? String(auth).replace(/^Bearer /, "") : null;
  const isService = key === SERVICE;
  const me = USERS[token ?? ""];
  const query = (table: string) => {
    (isService ? log.serviceReads : log.callerReads).push(table);
    const f: Record<string, unknown> = {};
    const q: any = new Proxy({}, {
      get(_t, prop: string) {
        if (prop === "eq") return (k: string, v: unknown) => { f[k] = v; return q; };
        if (prop === "maybeSingle" || prop === "single") return async () => {
          if (table === "user_profile") {
            if (me?.profileError) return { data: null, error: { message: "boom" } };
            return { data: me?.id === f.id ? me.profile : null, error: null };
          }
          return { data: null, error: null };
        };
        if (prop === "then") return (res: any, rej: any) => {
          let data: unknown[] = [];
          if (table === "functional_assignment") data = Object.values(USERS).find((x) => (x.profile as any)?.email === f.user_email)?.fa ?? [];
          return Promise.resolve({ data, error: null, count: 0 }).then(res, rej);
        };
        return () => q;
      },
    });
    return q;
  };
  return {
    from: query,
    rpc: async () => ({ data: null, error: null }),
    auth: { getUser: async () => (me ? { data: { user: { id: me.id, email: (me.profile as any).email } }, error: null } : { data: { user: null }, error: { message: "bad" } }) },
  };
}

vi.mock("npm:@supabase/supabase-js@2", () => ({ createClient: (_u: string, key: string, opts?: any) => fakeClient(key, opts) }));

let handler: (req: Request) => Promise<Response>;
beforeAll(async () => {
  const env: Record<string, string> = { SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: SERVICE, SUPABASE_ANON_KEY: "anon-key-yyyyyyyyyyyyyyyy", CRON_TOKEN: CRON };
  (globalThis as any).Deno = { env: { get: (k: string) => env[k] }, serve: (h: any) => { handler = h; } };
  (globalThis as any).fetch = async () => { log.emails++; return new Response("{}", { status: 200 }); };
  await import("../../issue-timesheet-links/index.ts");
});
beforeEach(() => { log.serviceReads.length = 0; log.callerReads.length = 0; log.emails = 0; });

const call = (body: unknown, token?: string) =>
  handler(new Request("https://x/functions/v1/issue-timesheet-links", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  }));
const ONE = { assignment_id: "11111111-1111-4111-8111-111111111111" };

describe("issue-timesheet-links handler: signed-in path", () => {
  it("no token → 401, bad token → 401", async () => {
    expect((await call(ONE)).status).toBe(401);
    expect((await call(ONE, "nope")).status).toBe(401);
  });
  for (const [tok, label] of [
    ["tok-caregiver", "a caregiver login"], ["tok-placement", "a placement agent"], ["tok-acct", "an accounting manager"],
    ["tok-hd", "a Home Director sending a link (not a correction)"], ["tok-inactive", "an inactive Executive Director"], ["tok-profile-error", "a login whose profile cannot be read"],
  ] as const) {
    it(`${label} → 403 and nothing is read with the service role`, async () => {
      for (const body of [ONE, { only_shift_ids: ["a"] }, { only_shift_ids: ["a"], reissue_rejected: true }].slice(0, tok === "tok-hd" ? 2 : 3)) {
        const res = await call(body, tok);
        expect(res.status, JSON.stringify(body)).toBe(403);
        expect(await res.json()).toEqual({ ok: false, error: "forbidden" });
      }
      expect(log.serviceReads).toEqual([]);
      expect(log.emails).toBe(0);
    });
  }
  for (const [tok, label] of [["tok-ed", "Executive Director"], ["tok-sched-grant", "Workforce:scheduling grant"], ["tok-ts-grant", "Workforce:timesheets grant"]] as const) {
    it(`${label} passes the gate (reaches the next rule: 400 only_shift_ids_required)`, async () => {
      const res = await call({}, tok);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ ok: false, error: "only_shift_ids_required" });
    });
  }
  it("a Home Director passes the gate for a correction link only", async () => {
    const res = await call({ only_shift_ids: ["a"], reissue_rejected: true }, "tok-hd");
    expect(res.status).not.toBe(403);
    expect(res.status).not.toBe(401);
  });
  it("the role lookup used the caller's own client, never the service role", async () => {
    await call({}, "tok-ed");
    expect(log.callerReads).toEqual(expect.arrayContaining(["user_profile", "functional_assignment"]));
    expect(log.serviceReads).not.toContain("user_profile");
  });
  it("override_to is still refused for an allowed seat", async () => {
    const res = await call({ ...ONE, override_to: "a@b.c" }, "tok-ed");
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ ok: false, error: "override_not_permitted" });
  });
});

describe("issue-timesheet-links handler: cron path is unchanged", () => {
  it("the cron token needs no login and no role lookup", async () => {
    const res = await call({ cron_token: CRON, dry_run: true });
    expect(res.status).not.toBe(401);
    expect(res.status).not.toBe(403);
    expect(log.callerReads).not.toContain("user_profile");
  });
  it("a wrong cron token with no login is 401", async () => {
    expect((await call({ cron_token: "wrong" })).status).toBe(401);
  });
});
