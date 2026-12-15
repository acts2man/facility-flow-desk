// A home-limited seat (caregiver / care-home staff / care-home admin / home admin) must only see residents at its own
// homes through the AI Help Desk assistant; a back-office seat keeps seeing everyone. The old behaviour (every active login,
// service-role reads, no home check) fails these tests. Pure rule first, then the real handler against a fake Supabase.

import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { state, resetLog, SERVICE_KEY, type Seat } from "./helpers/fakeSupabase.ts";
import { FIXTURE_ROWS, HOME_A, HOME_B, R } from "./helpers/residentFixture.ts";
import {
  resolveResidentScope, residentHomeId, limitedResidentAccess, isInactiveResident, normalizeRole, DENIED_TEXT, RESIDENT_BLOCKED_ROLES,
} from "../helpAssistantResidentScope.ts";

describe("resolveResidentScope (pure)", () => {
  const p = (o: Record<string, unknown> = {}) => ({ role: "user", is_admin: false, ...o });
  const one = (r: string | null) => [{ assigned_role: r }];
  it("the four home-limited seats are limited, legacy names normalized", () => {
    expect(resolveResidentScope({ profile: p(), assignments: one("caregiver") })).toEqual({ kind: "home_limited", role: "caregiver" });
    expect(resolveResidentScope({ profile: p(), assignments: one("care_home_staff") })).toEqual({ kind: "home_limited", role: "caregiver" });
    expect(resolveResidentScope({ profile: p(), assignments: one("home_admin") })).toEqual({ kind: "home_limited", role: "home_admin" });
    expect(resolveResidentScope({ profile: p(), assignments: one("care_home_admin") })).toEqual({ kind: "home_limited", role: "home_admin" });
  });
  it("back-office seats are unrestricted, exactly as before", () => {
    for (const r of ["executive_director", "office_manager", "compliance_manager", "app_manager", "accounting_manager", "resident_services_coordinator", "placement_agent", "home_director", "care_home_director"]) {
      expect(resolveResidentScope({ profile: p(), assignments: one(r) }), r).toEqual({ kind: "unrestricted" });
    }
  });
  it("the IT seat is blocked from resident look-ups - by its primary role, even for a platform admin; Home Director is not", () => {
    expect(resolveResidentScope({ profile: p(), assignments: one("it_department") })).toEqual({ kind: "blocked", role: "it_department" });
    expect(resolveResidentScope({ profile: p({ role: "admin" }), assignments: one("it_department") })).toEqual({ kind: "blocked", role: "it_department" });
    expect(resolveResidentScope({ profile: p(), assignments: one("home_director") })).toEqual({ kind: "unrestricted" });
    expect([...RESIDENT_BLOCKED_ROLES]).toEqual(["it_department"]);
    // IT as an ADDITIONAL role does not count (every other gate here keys on the primary role)
    expect(resolveResidentScope({ profile: p(), assignments: [{ assigned_role: "executive_director", additional_roles: ["it_department"] } as any] })).toEqual({ kind: "unrestricted" });
    // a platform admin with no row, or whose role lookup failed, is still never locked out
    expect(resolveResidentScope({ profile: p({ role: "admin" }), assignments: [] })).toEqual({ kind: "unrestricted" });
    expect(resolveResidentScope({ profile: p({ role: "admin" }), assignments: null })).toEqual({ kind: "unrestricted" });
    // a non-admin IT login whose lookup failed or is ambiguous is denied, not unrestricted
    expect(resolveResidentScope({ profile: p(), assignments: null })).toEqual({ kind: "denied" });
  });
  it("a platform admin is never scoped, even holding a scoped role row (AuthContext)", () => {
    expect(resolveResidentScope({ profile: p({ role: "admin" }), assignments: one("home_admin") })).toEqual({ kind: "unrestricted" });
    expect(resolveResidentScope({ profile: p({ is_admin: true }), assignments: [] })).toEqual({ kind: "unrestricted" });
  });
  it("fails closed: no profile, failed lookup, no row, two rows, blank role", () => {
    for (const a of [null, [], [{ assigned_role: "caregiver" }, { assigned_role: "executive_director" }], [{ assigned_role: null }], [{}]]) {
      expect(resolveResidentScope({ profile: p(), assignments: a as any })).toEqual({ kind: "denied" });
    }
    expect(resolveResidentScope({ profile: null, assignments: one("caregiver") })).toEqual({ kind: "denied" });
  });
  it("residentHomeId: the active assignment wins, else the latest; no assignment = no home", () => {
    const beds = { b1: { room_id: "r1" }, b2: { room_id: "r2" } }, rooms = { r1: { facility_id: HOME_A }, r2: { facility_id: HOME_B } };
    expect(residentHomeId([{ bed_id: "b1", status: "completed", start_date: "2025-01-01" }, { bed_id: "b2", status: "active", start_date: "2025-12-01" }], beds, rooms)).toBe(HOME_B);
    expect(residentHomeId([{ bed_id: "b1", status: "completed", start_date: "2024-01-01" }, { bed_id: "b2", status: "completed", start_date: "2025-01-01" }], beds, rooms)).toBe(HOME_B);
    expect(residentHomeId([], beds, rooms)).toBeNull();
    expect(residentHomeId([{ bed_id: "gone", status: "active" }], beds, rooms)).toBeNull();
  });
  it("limitedResidentAccess: own home only; former residents only for home admins", () => {
    const a = (role: string, status: string, homeId: string | null, allowed: string[] | null) => limitedResidentAccess({ role, residentStatus: status, homeId, allowedFacilityIds: allowed });
    expect(a("caregiver", "active", HOME_A, [HOME_A])).toEqual({ ok: true });
    expect(a("caregiver", "active", HOME_B, [HOME_A])).toEqual({ ok: false, reason: "other_home" });
    expect(a("caregiver", "active", null, [HOME_A])).toEqual({ ok: false, reason: "no_home" });
    expect(a("caregiver", "active", HOME_A, [])).toEqual({ ok: false, reason: "other_home" });
    expect(a("caregiver", "active", HOME_A, null)).toEqual({ ok: false, reason: "other_home" });
    expect(a("caregiver", "discharged", HOME_A, [HOME_A])).toEqual({ ok: false, reason: "former_resident" });
    expect(a("home_admin", "discharged", HOME_A, [HOME_A])).toEqual({ ok: true });
    expect(isInactiveResident("deceased")).toBe(true);
    expect(isInactiveResident("active")).toBe(false);
    expect(normalizeRole("care_home_admin")).toBe("home_admin");
    expect(Object.keys(DENIED_TEXT)).toEqual(expect.arrayContaining(["other_home", "former_resident", "no_home", "role_blocked", "unconfirmed"]));
  });
});

// ── The real handler ───────────────────────────────────────────────────────────

const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const USER = (sub: string) => `${b64({ alg: "HS256" })}.${b64({ role: "authenticated", sub })}.sig`;
const seat = (id: string, fa: string[], billing: Seat["billing"], extra: Partial<Seat> = {}): Seat => ({ id, email: `${id}@x.com`, active: true, fa, billing, ...extra });
const SEATS: Record<string, Seat> = {
  [USER("cg-a")]: seat("cg-a", ["caregiver"], false, { homes: [HOME_A] }),
  [USER("cg-b")]: seat("cg-b", ["caregiver"], false, { homes: [HOME_B] }),
  [USER("cg-staff-a")]: seat("cg-staff-a", ["care_home_staff"], false, { homes: [HOME_A] }),
  [USER("ha-a")]: seat("ha-a", ["care_home_admin"], false, { homes: [HOME_A] }),
  [USER("ha-nohome")]: seat("ha-nohome", ["home_admin"], false, { homes: [] }),
  [USER("cg-a-billing")]: seat("cg-a-billing", ["caregiver"], true, { homes: [HOME_A] }),
  [USER("ed")]: seat("ed", ["executive_director"], true),
  [USER("hd")]: seat("hd", ["home_director"], false),
  [USER("it")]: seat("it", ["it_department"], false),
  [USER("it-billing")]: seat("it-billing", ["it_department"], true),
  [USER("it-admin")]: seat("it-admin", ["it_department"], true, { profileRole: "admin" }),
  [USER("plat")]: seat("plat", [], false, { profileRole: "admin" }),
  [USER("two-rows")]: seat("two-rows", ["caregiver", "executive_director"], false, { homes: [HOME_A] }),
  [USER("no-row")]: seat("no-row", [], false),
};
const log = { toolResults: [] as any[] };
let script: { name: string; input: any }[] = [];

vi.mock("https://esm.sh/@supabase/supabase-js@2.45.0", async () => {
  const m = await import("./helpers/fakeSupabase.ts");
  return { createClient: m.createClient };
});
let handler: (req: Request) => Promise<Response>;
beforeAll(async () => {
  state.seats = SEATS; state.rows = FIXTURE_ROWS;
  const env: Record<string, string> = { SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY, SUPABASE_ANON_KEY: "anon-xxxxxxxx", ANTHROPIC_API_KEY: "k" };
  (globalThis as any).Deno = { env: { get: (k: string) => env[k] }, serve: (h: any) => { handler = h; } };
  (globalThis as any).fetch = async (_u: string, init: any) => {
    const last = JSON.parse(init.body).messages.slice(-1)[0];
    if (Array.isArray(last.content) && last.content[0]?.type === "tool_result") {
      for (const r of last.content) log.toolResults.push(JSON.parse(r.content));
      return new Response(JSON.stringify({ stop_reason: "end_turn", content: [{ type: "text", text: "done" }] }), { status: 200 });
    }
    return new Response(JSON.stringify({ stop_reason: "tool_use", content: script.map((s, i) => ({ type: "tool_use", id: `t${i}`, name: s.name, input: s.input })) }), { status: 200 });
  };
  await import("../../ai-help-assistant/index.ts");
});
beforeEach(() => { resetLog(); log.toolResults.length = 0; script = []; });
const ask = async (token: string, tools: typeof script) => {
  script = tools; log.toolResults.length = 0;
  const res = await handler(new Request("https://x/f", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }) }));
  expect(res.status).toBe(200);
  return log.toolResults.slice();
};
const names = (r: any) => (r.matches ?? []).map((m: any) => m.name).sort();

describe("find_resident", () => {
  it("a home-limited login at home A sees A's active resident only: not B's, not Eve (now at B), not Di (no home), not the discharged one", async () => {
    const [r] = await ask(USER("cg-a"), [{ name: "find_resident", input: { name: "Testwood" } }]);
    expect(names(r)).toEqual(["Avery Testwood"]);
    expect(JSON.stringify(r)).not.toContain(R.BOB);
  });
  it("searching a resident of another home by full name returns nothing", async () => {
    const [r] = await ask(USER("cg-a"), [{ name: "find_resident", input: { name: "Bob Testwood" } }]);
    expect(r).toEqual({ matches: [] });
    const [r2] = await ask(USER("cg-b"), [{ name: "find_resident", input: { name: "Bob Testwood" } }]);
    expect(names(r2)).toEqual(["Bob Testwood"]);
  });
  it("home B's login sees Bob and Eve (her active home is B), not Avery", async () => {
    const [r] = await ask(USER("cg-b"), [{ name: "find_resident", input: { name: "Testwood" } }]);
    expect(names(r)).toEqual(["Bob Testwood", "Eve Testwood"]);
  });
  it("legacy care_home_staff behaves as a caregiver; a home admin (even the legacy name) also sees the discharged resident of the home", async () => {
    expect(names((await ask(USER("cg-staff-a"), [{ name: "find_resident", input: { name: "Testwood" } }]))[0])).toEqual(["Avery Testwood"]);
    expect(names((await ask(USER("ha-a"), [{ name: "find_resident", input: { name: "Testwood" } }]))[0])).toEqual(["Avery Testwood", "Cy Testwood"]);
  });
  it("a home admin with no assigned homes sees nobody", async () => {
    expect((await ask(USER("ha-nohome"), [{ name: "find_resident", input: { name: "Testwood" } }]))[0]).toEqual({ matches: [] });
  });
  it("all-home seats still see every resident, with the same 10-row page as before", async () => {
    for (const t of [USER("ed"), USER("hd"), USER("plat")]) {
      state.log.reads.length = 0;
      const [r] = await ask(t, [{ name: "find_resident", input: { name: "Testwood" } }]);
      expect(names(r), t).toEqual(["Avery Testwood", "Bob Testwood", "Cy Testwood", "Di Testwood", "Eve Testwood"]);
      expect(state.log.reads.find((x) => x.table === "resident")?.limit).toBe(10);
    }
  });
});

describe("get_resident_overview and the billing tools", () => {
  it("another home's resident is refused with the app's own wording, and no resident data comes back", async () => {
    const [r] = await ask(USER("cg-a"), [{ name: "get_resident_overview", input: { resident_id: R.BOB } }]);
    expect(r.error).toBe("not_permitted");
    expect(r.message).toContain(DENIED_TEXT.other_home);
    expect(JSON.stringify(r)).not.toMatch(/Bob|Home B|LLC-0001/);
  });
  it("own home's resident is returned in full", async () => {
    const [r] = await ask(USER("cg-a"), [{ name: "get_resident_overview", input: { resident_id: R.AVERY } }]);
    expect(r).toMatchObject({ resident_id: R.AVERY, name: "Avery Testwood", facility: "Home A", status: "active" });
  });
  it("refusals: left the home (caregiver), no placement, current home is elsewhere, unknown id", async () => {
    expect((await ask(USER("cg-a"), [{ name: "get_resident_overview", input: { resident_id: R.CY } }]))[0].message).toContain(DENIED_TEXT.former_resident);
    expect((await ask(USER("cg-a"), [{ name: "get_resident_overview", input: { resident_id: R.DI } }]))[0].message).toContain(DENIED_TEXT.no_home);
    expect((await ask(USER("cg-a"), [{ name: "get_resident_overview", input: { resident_id: R.EVE } }]))[0].message).toContain(DENIED_TEXT.other_home);
    expect((await ask(USER("cg-a"), [{ name: "get_resident_overview", input: { resident_id: "99999999-9999-4999-8999-999999999999" } }]))[0]).toEqual({ error: "resident not found" });
  });
  it("all-home seats still open any resident", async () => {
    for (const t of [USER("ed"), USER("hd"), USER("plat")]) {
      expect((await ask(t, [{ name: "get_resident_overview", input: { resident_id: R.BOB } }]))[0], t).toMatchObject({ name: "Bob Testwood", facility: "Home B" });
    }
  });
  it("a home-limited login that also has billing access gets billing only for its own home's residents", async () => {
    const out = await ask(USER("cg-a-billing"), [
      { name: "get_billing_profiles", input: { resident_id: R.AVERY } }, { name: "get_billing_profiles", input: { resident_id: R.BOB } },
      { name: "get_invoices", input: { resident_id: R.BOB } }, { name: "get_account_summary", input: { resident_id: R.BOB } }, { name: "diagnose_missing_invoice", input: { resident_id: R.BOB } },
    ]);
    expect(out[0].profiles[0].rate_amount).toBe(7777.77);
    for (const r of out.slice(1)) expect(r.error).toBe("not_permitted");
    expect(JSON.stringify(out.slice(1))).not.toMatch(/9999|INV-BOB/);
  });
  it("a finance seat with no home limit still sees any resident's billing", async () => {
    const out = await ask(USER("ed"), [{ name: "get_billing_profiles", input: { resident_id: R.BOB } }]);
    expect(out[0].profiles[0].rate_amount).toBe(9999.99);
  });
});

describe("fails closed", () => {
  it("two role rows, no role row, or a failed role lookup: no resident data at all", async () => {
    for (const t of [USER("two-rows"), USER("no-row")]) {
      const out = await ask(t, [{ name: "find_resident", input: { name: "Testwood" } }, { name: "get_resident_overview", input: { resident_id: R.AVERY } }]);
      expect(out.map((r) => r.error), t).toEqual(["not_permitted", "not_permitted"]);
      expect(JSON.stringify(out)).not.toContain("Testwood");
    }
    state.failTables.add("functional_assignment");
    const out = await ask(USER("cg-a"), [{ name: "find_resident", input: { name: "Testwood" } }, { name: "get_resident_overview", input: { resident_id: R.AVERY } }]);
    expect(out.map((r) => r.error)).toEqual(["not_permitted", "not_permitted"]);
  });
  it("a failed read of the caller's homes, or of assignments, shows nothing", async () => {
    state.failTables.add("user_facility_access");
    expect((await ask(USER("cg-a"), [{ name: "find_resident", input: { name: "Testwood" } }]))[0].error).toBe("not_permitted");
    state.failTables.clear(); state.failTables.add("assignment");
    const [a, b] = await ask(USER("cg-a"), [{ name: "find_resident", input: { name: "Testwood" } }, { name: "get_resident_overview", input: { resident_id: R.AVERY } }]);
    expect(JSON.stringify(a)).not.toContain("Testwood");
    expect(b.error).toBeTruthy();
    expect(JSON.stringify(b)).not.toContain("Avery");
  });
  it("navigation is still available when the scope cannot be confirmed", async () => {
    const res = await handler(new Request("https://x/f", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${USER("no-row")}` }, body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }) }));
    expect(res.status).toBe(200);
  });
});

describe("the IT seat", () => {
  const ALL_RESIDENT_TOOLS = [
    { name: "find_resident", input: { name: "Testwood" } }, { name: "get_resident_overview", input: { resident_id: R.AVERY } },
    { name: "get_billing_profiles", input: { resident_id: R.AVERY } }, { name: "get_invoices", input: { resident_id: R.AVERY } },
    { name: "get_account_summary", input: { resident_id: R.AVERY } }, { name: "diagnose_missing_invoice", input: { resident_id: R.AVERY } },
  ];
  const READ_TABLES = ["resident", "assignment", "bed", "room", "facility", "billing_profile", "payer_alias", "accounting_invoice", "v_active_resident_holds"];
  it("is refused with a plain 'not permitted' message by find_resident, get_resident_overview and all four billing tools", async () => {
    for (const t of [USER("it"), USER("it-billing"), USER("it-admin")]) {
      state.log.reads.length = 0; state.log.rpcs.length = 0;
      const out = await ask(t, ALL_RESIDENT_TOOLS);
      expect(out, t).toHaveLength(6);
      for (const r of out) {
        expect(r.error).toBe("not_permitted");
        expect(r.message).toContain(DENIED_TEXT.role_blocked);
      }
      // no resident, placement or billing data was read for them, by anyone, and the billing question was never even asked
      expect(state.log.reads.filter((x) => READ_TABLES.includes(x.table)), t).toEqual([]);
      expect(state.log.rpcs, t).toEqual([]);
      expect(JSON.stringify(out)).not.toMatch(/Testwood|Home A|7777|INV-AVERY|LLC-0001/);
    }
  });
  it("keeps everything else in the assistant: signs in, navigation and how-to help still work", async () => {
    script = [{ name: "navigate_ui", input: { screen: "help_desk", label: "Help Desk" } }];
    const res = await handler(new Request("https://x/f", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${USER("it")}` }, body: JSON.stringify({ messages: [{ role: "user", content: "how do I reset a password?" }] }) }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.actions).toEqual([{ type: "navigate", screen: "help_desk", resident_id: null, label: "Help Desk" }]);
    script = [];
    const how = await handler(new Request("https://x/f", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${USER("it")}` }, body: JSON.stringify({ messages: [{ role: "user", content: "how do I add a user?" }] }) }));
    expect((await how.json()).success).toBe(true);
  });
  it("Home Director and finance seats are unchanged: they still find, open and (finance) see billing for any resident", async () => {
    for (const t of [USER("hd"), USER("ed"), USER("plat")]) {
      const out = await ask(t, [{ name: "find_resident", input: { name: "Testwood" } }, { name: "get_resident_overview", input: { resident_id: R.BOB } }]);
      expect(names(out[0]), t).toEqual(["Avery Testwood", "Bob Testwood", "Cy Testwood", "Di Testwood", "Eve Testwood"]);
      expect(out[1], t).toMatchObject({ name: "Bob Testwood", facility: "Home B" });
    }
    const fin = await ask(USER("ed"), [{ name: "get_billing_profiles", input: { resident_id: R.BOB } }, { name: "get_invoices", input: { resident_id: R.BOB } }]);
    expect(fin[0].profiles[0].rate_amount).toBe(9999.99);
    expect(fin[1].invoices[0].number).toBe("INV-BOB");
    // Home Director still has no billing role: the billing tools still say so, in the billing words
    const hdBilling = await ask(USER("hd"), [{ name: "get_billing_profiles", input: { resident_id: R.AVERY } }]);
    expect(hdBilling[0].error).toBe("not_permitted");
    expect(hdBilling[0].message).not.toContain(DENIED_TEXT.role_blocked);
  });
});
