// send-mc-notification: every accept and every refuse, with no network and no real email.
//   - Resend and the attachment download are a stub `fetch` that THROWS on any URL the test has not allowed, so a request that
//     slips past a guard fails the test instead of reaching the internet.
//   - Auth, the database and the sandbox switch are stubs too.
// The role rule is also checked against the REAL canAccess in src/lib/permissions.js (drift test).
import { describe, it, expect, vi } from "vitest";
import {
  ALLOWED_BCC,
  FALLBACK_TO,
  allowedAttachmentUrl,
  canReachActivationWizard,
  checkRecipients,
  handleMcNotification,
  oneAddress,
  type McDeps,
  type RoleInputs,
} from "../mcNotification";
import { canAccess, ROLE_NAV_ACCESS } from "../../../../src/lib/permissions.js";
import { TAB_CHILDREN } from "../../../../src/lib/tabAccessConfig.js";

const ANON = "anon-key-value", SERVICE = "service-key-value", CRON = "scheduler-token-value";
const SUPA = "https://ntkmjjfjlipdqxkykrtw.supabase.co";
const GOOD_PUBLIC = `${SUPA}/storage/v1/object/public/discharge-paperwork/abc/def.pdf`;
const GOOD_SIGNED = `${SUPA}/storage/v1/object/sign/discharge-paperwork/abc/def.pdf?token=eyJ.x.y`;
const PATH = "/activation/3f2b1c9e-0000-4000-8000-000000000001";

// ── role rule vs the real canAccess ───────────────────────────────────────────────────────────────────────────────────

const ALL_ROLES: Array<string | null> = [...Object.keys(ROLE_NAV_ACCESS), "executive", "director", "staff", "bogus_role", null];
const ADDITIONAL_SETS: string[][] = [[], ...Object.keys(ROLE_NAV_ACCESS).map((r) => [r]), ["resident_services_coordinator", "placement_agent"], ["operations"]];

// What the browser does (AuthContext): the primary role is the assignment's, else app_manager for a platform admin, else none.
function realCanAccess(role: string | null, platform: string, isAdmin: boolean, additional: string[], tabs: unknown[]): boolean {
  const isPlatformAdmin = platform === "admin" || isAdmin;
  const primary = role ? role : isPlatformAdmin ? "app_manager" : null;
  return canAccess(primary, platform, PATH, additional, tabs as string[]);
}
const mine = (role: string | null, platform: string, isAdmin: boolean, additional: string[], tabs: unknown): boolean =>
  canReachActivationWizard({ assignedRole: role, additionalRoles: additional, platformRole: platform, isAdminFlag: isAdmin, tabAccess: tabs });

describe("role rule mirrors the real canAccess(.., /activation/:residentId, ..)", () => {
  it("every role x platform role x is_admin x additional-role set x small tab sets", () => {
    const tabSets: string[][] = [[], ["Placement"], ["Facilities:care-homes"], ["Placement", "Workforce"]];
    let n = 0;
    for (const role of ALL_ROLES) for (const platform of ["user", "admin"]) for (const isAdmin of [false, true])
      for (const add of ADDITIONAL_SETS) for (const tabs of tabSets) {
        expect(mine(role, platform, isAdmin, add, tabs), JSON.stringify({ role, platform, isAdmin, add, tabs }))
          .toBe(realCanAccess(role, platform, isAdmin, add, tabs));
        n++;
      }
    expect(n).toBeGreaterThan(5000);
  });

  it("every tab_access token (all groups, all group:child tokens, plus the known bare keys) for every role", () => {
    const tokens = new Set<string>(["Placement", "Facilities", "Finance", "Documents", "Reports", "Residents", "Workforce", "Operations",
      "Pipeline", "Compliance", "Bank Activity", "Setup", "System", "Billing", "Communications", "not-a-token", ""]);
    for (const [g, kids] of Object.entries(TAB_CHILDREN as Record<string, Array<{ key: string }>>)) {
      tokens.add(g);
      for (const k of kids) tokens.add(`${g}:${k.key}`);
    }
    const unlocking: string[] = [];
    for (const t of tokens) {
      if (realCanAccess("caregiver", "user", false, [], [t])) unlocking.push(t);
      for (const role of ALL_ROLES) for (const platform of ["user", "admin"]) {
        expect(mine(role, platform, false, [], [t]), JSON.stringify({ role, platform, t })).toBe(realCanAccess(role, platform, false, [], [t]));
      }
    }
    // The one token the rule relies on. If permissions.js ever unlocks the route with another token this fails, loudly.
    expect(unlocking).toEqual(["Placement"]);
  });

  it("malformed inputs never widen the rule", () => {
    for (const bad of [null, undefined, "Placement", { Placement: true }, 5, [5, null, { a: 1 }]]) {
      expect(mine("caregiver", "user", false, [], bad)).toBe(false);
    }
    expect(canReachActivationWizard({ assignedRole: "caregiver", additionalRoles: "resident_services_coordinator", platformRole: "user", isAdminFlag: false, tabAccess: [] })).toBe(false);
    expect(canReachActivationWizard({ assignedRole: null, additionalRoles: [], platformRole: null, isAdminFlag: false, tabAccess: [] })).toBe(false);
  });

  // The 8 active logins on live read 2026-11-29 (role shapes only; no names or addresses), and what the real canAccess says.
  it("the 8 real active login shapes", () => {
    const logins: Array<[string, string, string | null, string[], string[], boolean]> = [
      ["compliance_manager", "user", "compliance_manager", [], ["Communications", "Documents", "Facilities:care-homes", "Residents", "Workforce"], true],
      ["accounting_manager + additional RSC", "user", "accounting_manager", ["resident_services_coordinator", "placement_agent"], ["Facilities:care-homes", "Facilities:bed-lease", "Facilities:partner-facilities"], true],
      ["app_manager", "admin", "app_manager", [], [], true],
      ["office_manager", "user", "office_manager", ["resident_services_coordinator", "placement_agent", "accounting_manager"], ["Workforce"], true],
      ["placement_agent #1", "user", "placement_agent", [], [], false],
      ["executive_director", "admin", "executive_director", ["operations", "resident_services_coordinator"], [], true],
      ["compliance_manager #2", "user", "compliance_manager", [], ["Communications"], true],
      ["placement_agent #2", "user", "placement_agent", [], [], false],
    ];
    for (const [label, platform, role, add, tabs, expected] of logins) {
      expect(mine(role, platform, false, add, tabs), label).toBe(expected);
      expect(realCanAccess(role, platform, false, add, tabs), `${label} (real canAccess)`).toBe(expected);
    }
  });
});

// ── recipients and attachment, as pure rules ──────────────────────────────────────────────────────────────────────────

describe("oneAddress", () => {
  it("accepts a string, a one-element array, and 'none'", () => {
    expect(oneAddress("a@b.c")).toEqual({ ok: true, address: "a@b.c" });
    expect(oneAddress(["a@b.c"])).toEqual({ ok: true, address: "a@b.c" });
    expect(oneAddress(undefined)).toEqual({ ok: true, address: null });
    expect(oneAddress(null)).toEqual({ ok: true, address: null });
  });
  it("refuses two addresses, empty arrays, non-strings", () => {
    for (const v of [["a@b.c", "d@e.f"], [], [1], 5, { a: 1 }, true]) expect(oneAddress(v)).toEqual({ ok: false });
  });
});

describe("checkRecipients", () => {
  const none = async () => false;
  it("the fallback address and the fixed bcc pass", async () => {
    expect(await checkRecipients(FALLBACK_TO, ALLOWED_BCC, none)).toEqual({ ok: true, to: FALLBACK_TO, bcc: ALLOWED_BCC });
    expect(await checkRecipients([FALLBACK_TO], [ALLOWED_BCC], none)).toEqual({ ok: true, to: FALLBACK_TO, bcc: ALLOWED_BCC });
  });
  it("a missing bcc is allowed", async () => {
    expect(await checkRecipients(FALLBACK_TO, undefined, none)).toEqual({ ok: true, to: FALLBACK_TO, bcc: null });
  });
  it("a stored payer_alias address passes only when the lookup says it is stored", async () => {
    const asked: string[] = [];
    const lookup = async (a: string) => { asked.push(a); return a === "stored@mastercareplan.com"; };
    expect((await checkRecipients("stored@mastercareplan.com", ALLOWED_BCC, lookup)).ok).toBe(true);
    expect((await checkRecipients("other@mastercareplan.com", ALLOWED_BCC, lookup)).ok).toBe(false);
    expect(asked).toEqual(["stored@mastercareplan.com", "other@mastercareplan.com"]);
  });
  it("the fallback never asks the database", async () => {
    const lookup = vi.fn(async () => false);
    await checkRecipients(FALLBACK_TO, ALLOWED_BCC, lookup);
    expect(lookup).not.toHaveBeenCalled();
  });
  it("exact match only: no case folding, trimming, display names, lists or domain rule", async () => {
    const bad = [
      "Notification@mastercareplan.com", " notification@mastercareplan.com", "notification@mastercareplan.com ",
      "notification@mastercareplan.com,evil@example.com", "notification@mastercareplan.com;evil@example.com",
      "Notification <notification@mastercareplan.com>", "anyone@mastercareplan.com", "notification@mastercareplan.com.evil.com",
      "evil@example.com", "",
    ];
    for (const to of bad) expect((await checkRecipients(to, ALLOWED_BCC, none)).ok, JSON.stringify(to)).toBe(false);
    for (const bcc of ["billing@sacseniorcarecrm.com", "Billing@sacseniorcarecrm.com,evil@example.com", "evil@example.com", "", "x@sacseniorcarecrm.com"]) {
      expect((await checkRecipients(FALLBACK_TO, bcc, none)).ok, JSON.stringify(bcc)).toBe(false);
    }
  });
  it("more than one to / bcc is refused", async () => {
    expect((await checkRecipients([FALLBACK_TO, FALLBACK_TO], ALLOWED_BCC, none)).ok).toBe(false);
    expect((await checkRecipients(FALLBACK_TO, [ALLOWED_BCC, ALLOWED_BCC], none)).ok).toBe(false);
  });
});

describe("allowedAttachmentUrl", () => {
  it("our own host, discharge-paperwork bucket, public or signed", () => {
    expect(allowedAttachmentUrl(GOOD_PUBLIC, SUPA)).toBe(GOOD_PUBLIC);
    expect(allowedAttachmentUrl(GOOD_SIGNED, SUPA)).toBe(GOOD_SIGNED);
  });
  it("refuses every other host, scheme, bucket, route and trick", () => {
    const bad: unknown[] = [
      "http://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/discharge-paperwork/a.pdf", // not https
      "https://evil.example.com/storage/v1/object/public/discharge-paperwork/a.pdf", // other host
      "https://ntkmjjfjlipdqxkykrtw.supabase.co.evil.com/storage/v1/object/public/discharge-paperwork/a.pdf", // lookalike
      "https://ntkmjjfjlipdqxkykrtw.supabase.co@evil.com/storage/v1/object/public/discharge-paperwork/a.pdf", // userinfo trick
      "https://user:pw@ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/discharge-paperwork/a.pdf", // credentials
      "https://ntkmjjfjlipdqxkykrtw.supabase.co:8443/storage/v1/object/public/discharge-paperwork/a.pdf", // port
      `${SUPA}/storage/v1/object/public/resident-documents/a.pdf`, // other bucket
      `${SUPA}/storage/v1/object/public/billing-documents/a.pdf`,
      `${SUPA}/storage/v1/object/public/discharge-paperwork-2/a.pdf`, // bucket prefix
      `${SUPA}/storage/v1/object/public/discharge-paperwork/../resident-documents/a.pdf`, // dot segments
      `${SUPA}/storage/v1/object/public/discharge-paperwork/%2e%2e/resident-documents/a.pdf`,
      `${SUPA}/storage/v1/object/public/discharge-paperwork/a%2fb.pdf`, // encoded separator
      `${SUPA}/storage/v1/object/public/discharge-paperwork/a%5cb.pdf`, // encoded backslash
      `${SUPA}/storage/v1/object/public/discharge-paperwork/a%00.pdf`, // control character
      `${SUPA}/storage/v1/object/public/discharge-paperwork/`, // no object
      `${SUPA}/storage/v1/object/public/discharge-paperwork//a.pdf`, // empty segment
      `${SUPA}/storage/v1/object/authenticated/discharge-paperwork/a.pdf`, // route not allowed
      `${SUPA}/storage/v1/object/list/discharge-paperwork`,
      `${SUPA}/rest/v1/payer_alias?select=*`,
      "file:///etc/passwd", "data:text/plain,hi", "javascript:alert(1)", "ftp://x/y", "//evil.example.com/a.pdf",
      "http://169.254.169.254/latest/meta-data/", "http://localhost:54321/storage/v1/object/public/discharge-paperwork/a.pdf",
      "", "not a url", null, undefined, 5, {}, [GOOD_PUBLIC], "x".repeat(5000),
    ];
    for (const u of bad) expect(allowedAttachmentUrl(u, SUPA), JSON.stringify(u)).toBeNull();
  });
});

// ── the handler, with every dependency stubbed ────────────────────────────────────────────────────────────────────────

const RSC: RoleInputs = { assignedRole: "resident_services_coordinator", additionalRoles: [], platformRole: "user", isAdminFlag: false, tabAccess: [] };
const PLACEMENT: RoleInputs = { assignedRole: "placement_agent", additionalRoles: [], platformRole: "user", isAdminFlag: false, tabAccess: [] };
const ACCT_PLUS_RSC: RoleInputs = { assignedRole: "accounting_manager", additionalRoles: ["resident_services_coordinator", "placement_agent"], platformRole: "user", isAdminFlag: false, tabAccess: [] };

type Calls = { url: string; init?: RequestInit }[];
function makeDeps(over: Partial<McDeps> & { sandbox?: boolean; users?: Record<string, { id: string; active: boolean; bannedUntil: string | null }>; roles?: Record<string, RoleInputs | "ambiguous" | null>; aliasEmails?: string[]; attachmentStatus?: number } = {}) {
  const calls: Calls = [];
  const log: Array<[string, Record<string, unknown>]> = [];
  const users = over.users ?? { "user-rsc": { id: "u-rsc", active: true, bannedUntil: null } };
  const roles = over.roles ?? { "u-rsc": RSC };
  const stubFetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === "https://api.resend.com/emails") return new Response(JSON.stringify({ id: "stub-id" }), { status: 200 });
    if (url === GOOD_PUBLIC || url === GOOD_SIGNED) return new Response(new Uint8Array([37, 80, 68, 70]), { status: over.attachmentStatus ?? 200 });
    throw new Error("UNEXPECTED NETWORK CALL: " + url);
  }) as typeof fetch;
  const deps: McDeps = {
    env: { supabaseUrl: SUPA, anonKey: ANON, serviceKey: SERVICE, cronToken: CRON, resendKey: "re_stub" },
    lookupUser: vi.fn(async (jwt: string) => users[jwt] ?? null),
    loadRoleInputs: vi.fn(async (id: string) => (id in roles ? roles[id] : null)),
    aliasHasEmail: vi.fn(async (a: string) => (over.aliasEmails ?? []).includes(a)),
    sandboxOn: vi.fn(async () => over.sandbox ?? false),
    fetch: stubFetch,
    log: (e, f) => { log.push([e, f]); },
    ...over,
  };
  return { deps, calls, log };
}
const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("https://x.supabase.co/functions/v1/send-mc-notification", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
const good = (extra: Record<string, unknown> = {}) => ({ to: FALLBACK_TO, bcc: ALLOWED_BCC, subject: "Move-in", text: "hello", attachment_url: GOOD_PUBLIC, attachment_filename: "d.pdf", ...extra });
const asUser = { Authorization: "Bearer user-rsc" };
const resendCalls = (c: Calls) => c.filter((x) => x.url === "https://api.resend.com/emails");

describe("handler: callers that are refused (no download, no email, no database read of roles)", () => {
  async function expectNothingHappened(res: Response, status: number, calls: Calls) {
    expect(res.status).toBe(status);
    expect((await res.json()).success).toBe(false);
    expect(calls).toEqual([]);
  }
  it("no credential at all", async () => {
    const { deps, calls } = makeDeps();
    await expectNothingHappened(await handleMcNotification(post(good()), deps), 401, calls);
  });
  it("the public anon key (a valid JWT) is refused before Auth is even asked", async () => {
    const { deps, calls } = makeDeps();
    await expectNothingHappened(await handleMcNotification(post(good(), { Authorization: `Bearer ${ANON}` }), deps), 401, calls);
    expect(deps.lookupUser).not.toHaveBeenCalled();
  });
  it("the anon key in the apikey header only", async () => {
    const { deps, calls } = makeDeps();
    await expectNothingHappened(await handleMcNotification(post(good(), { apikey: ANON }), deps), 401, calls);
  });
  it("a token Auth does not know", async () => {
    const { deps, calls } = makeDeps();
    await expectNothingHappened(await handleMcNotification(post(good(), { Authorization: "Bearer made-up" }), deps), 401, calls);
  });
  it("a wrong cron_token and a wrong service key", async () => {
    const { deps, calls } = makeDeps();
    await expectNothingHappened(await handleMcNotification(post(good({ cron_token: "nope" })), deps), 401, calls);
    await expectNothingHappened(await handleMcNotification(post(good(), { Authorization: "Bearer nope", apikey: "nope" }), deps), 401, calls);
  });
  it("an unset CRON_TOKEN accepts nothing (an empty token must not match)", async () => {
    const { deps, calls } = makeDeps({ env: { supabaseUrl: SUPA, anonKey: ANON, serviceKey: SERVICE, cronToken: "", resendKey: "re_stub" } });
    await expectNothingHappened(await handleMcNotification(post(good({ cron_token: "" })), deps), 401, calls);
  });
  it("an inactive profile", async () => {
    const { deps, calls } = makeDeps({ users: { "user-rsc": { id: "u-rsc", active: false, bannedUntil: null } } });
    await expectNothingHappened(await handleMcNotification(post(good(), asUser), deps), 401, calls);
  });
  it("a banned login", async () => {
    const { deps, calls } = makeDeps({ users: { "user-rsc": { id: "u-rsc", active: true, bannedUntil: "2999-01-01T00:00:00Z" } } });
    await expectNothingHappened(await handleMcNotification(post(good(), asUser), deps), 401, calls);
  });
  it("Auth lookup throwing", async () => {
    const { deps, calls } = makeDeps({ lookupUser: vi.fn(async () => { throw new Error("auth down"); }) });
    await expectNothingHappened(await handleMcNotification(post(good(), asUser), deps), 401, calls);
  });
  it("a signed-in placement_agent (cannot open the wizard) -> 403", async () => {
    const { deps, calls, log } = makeDeps({ users: { "user-pa": { id: "u-pa", active: true, bannedUntil: null } }, roles: { "u-pa": PLACEMENT } });
    await expectNothingHappened(await handleMcNotification(post(good(), { Authorization: "Bearer user-pa" }), deps), 403, calls);
    expect(log.some(([e, f]) => e === "MC_NOTIFY_REFUSED" && f.reason === "role_not_allowed")).toBe(true);
  });
  it("a login with no profile, and one with two assignment rows -> 403", async () => {
    const a = makeDeps({ roles: {} });
    await expectNothingHappened(await handleMcNotification(post(good(), asUser), a.deps), 403, a.calls);
    const b = makeDeps({ roles: { "u-rsc": "ambiguous" } });
    await expectNothingHappened(await handleMcNotification(post(good(), asUser), b.deps), 403, b.calls);
  });
  it("the role lookup throwing fails closed (nothing sent)", async () => {
    const { deps, calls } = makeDeps({ loadRoleInputs: vi.fn(async () => { throw new Error("db down"); }) });
    const res = await handleMcNotification(post(good(), asUser), deps);
    expect((await res.json()).success).toBe(false);
    expect(calls).toEqual([]);
  });
  it("logs reasons only: no token, address or file name ever appears in a log line", async () => {
    const { deps, log } = makeDeps();
    await handleMcNotification(post(good({ to: "secret-target@example.com" }), { Authorization: "Bearer made-up" }), deps);
    await handleMcNotification(post(good({ to: "secret-target@example.com" }), asUser), deps);
    const text = JSON.stringify(log);
    for (const s of ["made-up", "secret-target", "d.pdf", GOOD_PUBLIC, SERVICE, CRON, ANON]) expect(text).not.toContain(s);
  });
});

describe("handler: callers that are accepted, against a stubbed Resend (no real email)", () => {
  it("a resident_services_coordinator, sandbox ON: goes to the two bookkeeping inboxes, with the attachment", async () => {
    const { deps, calls } = makeDeps({ sandbox: true });
    const res = await handleMcNotification(post(good(), asUser), deps);
    const out = await res.json();
    expect(res.status).toBe(200);
    expect(out).toMatchObject({ success: true, sandbox: true });
    const sent = JSON.parse(String(resendCalls(calls)[0].init?.body));
    expect(sent.to).toEqual(["ninaj1984@gmail.com", "reputationanalysts@gmail.com"]);
    expect(sent.bcc).toBeUndefined();
    expect(sent.subject).toBe("[SANDBOX] Move-in");
    expect(sent.attachments[0]).toMatchObject({ filename: "d.pdf", content: btoa("%PDF") });
  });
  it("sandbox OFF: exactly the fallback `to` and the fixed bcc, nothing else", async () => {
    const { deps, calls } = makeDeps({ sandbox: false });
    const res = await handleMcNotification(post(good(), asUser), deps);
    expect((await res.json()).success).toBe(true);
    const sent = JSON.parse(String(resendCalls(calls)[0].init?.body));
    expect(sent.to).toEqual([FALLBACK_TO]);
    expect(sent.bcc).toEqual([ALLOWED_BCC]);
    expect(sent.from).toBe("Sacramento Senior Care <billing@sacseniorcarecrm.com>");
  });
  it("the accounting_manager login that also holds resident_services_coordinator is allowed (matches canAccess)", async () => {
    const { deps } = makeDeps({ users: { "user-acct": { id: "u-acct", active: true, bannedUntil: null } }, roles: { "u-acct": ACCT_PLUS_RSC } });
    const res = await handleMcNotification(post(good(), { Authorization: "Bearer user-acct" }), deps);
    expect((await res.json()).success).toBe(true);
  });
  it("a stored payer_alias address is accepted as `to`", async () => {
    const { deps, calls } = makeDeps({ aliasEmails: ["movein@payer.example"] });
    const res = await handleMcNotification(post(good({ to: "movein@payer.example" }), asUser), deps);
    expect((await res.json()).success).toBe(true);
    expect(JSON.parse(String(resendCalls(calls)[0].init?.body)).to).toEqual(["movein@payer.example"]);
  });
  it("the service key (Bearer or apikey header) and the scheduler token still work, and skip the role lookup", async () => {
    for (const headers of [{ Authorization: `Bearer ${SERVICE}` }, { apikey: SERVICE }, {}]) {
      const { deps, calls } = makeDeps();
      const body = Object.keys(headers).length ? good() : good({ cron_token: CRON });
      const res = await handleMcNotification(post(body, headers), deps);
      expect((await res.json()).success, JSON.stringify(headers)).toBe(true);
      expect(deps.loadRoleInputs).not.toHaveBeenCalled();
      expect(JSON.stringify(calls)).not.toContain(CRON);
    }
  });
  it("a signed attachment link (the form the wizard sends once the bucket is private) is accepted", async () => {
    const { deps } = makeDeps();
    const res = await handleMcNotification(post(good({ attachment_url: GOOD_SIGNED }), asUser), deps);
    expect((await res.json()).success).toBe(true);
  });
  it("no attachment at all is fine, and no bcc is fine", async () => {
    const { deps, calls } = makeDeps();
    const res = await handleMcNotification(post({ to: FALLBACK_TO, subject: "s" }, asUser), deps);
    expect((await res.json()).success).toBe(true);
    expect(calls.map((c) => c.url)).toEqual(["https://api.resend.com/emails"]);
  });
  it("unchanged behavior: missing subject / recipient answer 200 with success:false", async () => {
    const { deps } = makeDeps();
    const a = await handleMcNotification(post(good({ subject: "" }), asUser), deps);
    expect(a.status).toBe(200);
    expect(await a.json()).toEqual({ success: false, error: "missing subject" });
    const b = await handleMcNotification(post(good({ to: undefined }), asUser), deps);
    expect(await b.json()).toEqual({ success: false, error: "missing recipient (to)" });
  });
});

describe("handler: recipients are refused before anything is downloaded or sent", () => {
  const cases: Array<[string, Record<string, unknown>]> = [
    ["an arbitrary address", { to: "victim@example.com" }],
    ["two recipients as a list", { to: [FALLBACK_TO, "victim@example.com"] }],
    ["two recipients in one string", { to: `${FALLBACK_TO}, victim@example.com` }],
    ["a different case", { to: "Notification@mastercareplan.com" }],
    ["another address at the same domain", { to: "someone@mastercareplan.com" }],
    ["an arbitrary bcc", { bcc: "spy@example.com" }],
    ["two bcc", { bcc: [ALLOWED_BCC, "spy@example.com"] }],
    ["a bcc with different case", { bcc: "billing@sacseniorcarecrm.com" }],
    ["a non-string to", { to: { a: 1 } }],
  ];
  for (const [label, extra] of cases) {
    it(label, async () => {
      const { deps, calls } = makeDeps();
      const res = await handleMcNotification(post(good(extra), asUser), deps);
      expect(res.status).toBe(422);
      expect((await res.json()).success).toBe(false);
      expect(calls).toEqual([]);
    });
  }
  it("also refused for the service key and the scheduler token (the rule is not role-based)", async () => {
    const a = makeDeps();
    expect((await handleMcNotification(post(good({ to: "victim@example.com" }), { Authorization: `Bearer ${SERVICE}` }), a.deps)).status).toBe(422);
    const b = makeDeps();
    expect((await handleMcNotification(post(good({ to: "victim@example.com", cron_token: CRON })), b.deps)).status).toBe(422);
    expect([...a.calls, ...b.calls]).toEqual([]);
  });
  it("sandbox ON does not excuse a bad recipient", async () => {
    const { deps, calls } = makeDeps({ sandbox: true });
    const res = await handleMcNotification(post(good({ to: "victim@example.com" }), asUser), deps);
    expect(res.status).toBe(422);
    expect(calls).toEqual([]);
  });
  it("an alias lookup failure refuses (503), it does not fall back to allowing", async () => {
    const { deps, calls } = makeDeps({ aliasHasEmail: vi.fn(async () => { throw new Error("db"); }) });
    const res = await handleMcNotification(post(good({ to: "movein@payer.example" }), asUser), deps);
    expect(res.status).toBe(503);
    expect(calls).toEqual([]);
  });
  it("non-string subject/text/filename are refused", async () => {
    for (const extra of [{ subject: { a: 1 } }, { text: ["x"] }, { attachment_filename: 5 }]) {
      const { deps, calls } = makeDeps();
      const res = await handleMcNotification(post(good(extra), asUser), deps);
      expect(res.status).toBe(422);
      expect(calls).toEqual([]);
    }
  });
});

describe("handler: attachment rules", () => {
  const badUrls = [
    "https://evil.example.com/steal.pdf",
    "http://ntkmjjfjlipdqxkykrtw.supabase.co/storage/v1/object/public/discharge-paperwork/abc/def.pdf",
    `${SUPA}/storage/v1/object/public/resident-documents/abc/def.pdf`,
    `${SUPA}/storage/v1/object/public/discharge-paperwork/../resident-documents/x.pdf`,
    "https://ntkmjjfjlipdqxkykrtw.supabase.co@evil.example.com/storage/v1/object/public/discharge-paperwork/a.pdf",
    "http://169.254.169.254/latest/meta-data/",
    "file:///etc/passwd",
  ];
  for (const url of badUrls) {
    it(`refuses ${url} without fetching it`, async () => {
      const { deps, calls } = makeDeps();
      const res = await handleMcNotification(post(good({ attachment_url: url }), asUser), deps);
      expect(res.status).toBe(422);
      expect(calls).toEqual([]);
    });
  }
  it("downloads with redirects OFF (redirect: 'manual')", async () => {
    const { deps, calls } = makeDeps();
    await handleMcNotification(post(good(), asUser), deps);
    expect(calls[0].url).toBe(GOOD_PUBLIC);
    expect(calls[0].init?.redirect).toBe("manual");
  });
  it("a redirect answer from our own host is refused and nothing is sent", async () => {
    for (const status of [301, 302, 303, 307, 308]) {
      const { deps, calls } = makeDeps({ attachmentStatus: status });
      const res = await handleMcNotification(post(good(), asUser), deps);
      expect((await res.json()).success).toBe(false);
      expect(resendCalls(calls)).toEqual([]);
      expect(calls.map((c) => c.url)).toEqual([GOOD_PUBLIC]); // never followed
    }
  });
  it("a failed download sends nothing (unchanged message)", async () => {
    const { deps, calls } = makeDeps({ attachmentStatus: 404 });
    const res = await handleMcNotification(post(good(), asUser), deps);
    expect(await res.json()).toEqual({ success: false, error: "attachment download failed" });
    expect(resendCalls(calls)).toEqual([]);
  });
});

describe("index.ts stays a thin wrapper", () => {
  it("delegates to handleMcNotification, makes no decision of its own, and is declared in config.toml with verify_jwt on (a merge deploys it)", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../../send-mc-notification/index.ts", import.meta.url), "utf8");
    expect(src).toContain("handleMcNotification");
    expect(src).not.toMatch(/api\.resend\.com|BOOKKEEPING|\.to\b.*body|attachment_url/);
    const cfg = readFileSync(new URL("../../../config.toml", import.meta.url), "utf8");
    expect(cfg).toMatch(/\[functions\.send-mc-notification\]\s*\nverify_jwt = true/);
  });
});
