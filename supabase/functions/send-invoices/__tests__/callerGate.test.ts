// The caller gate on the REAL send-invoices handler (FakeDb behind supabase-js, Resend and Stripe stubbed).
// PROVEN WHEN: with a queued, due invoice in the database, a request from the anon key, from no credential, from an
// inactive / banned / wrong-role login reaches no invoice (HTTP 401, ZERO Resend calls, ZERO database writes), while
// the four legitimate callers still send exactly as before: the vault service_role JWT with the sweep token (cron job
// 16), the function's own service key (send-collections-reminders), the sweep token, and a signed-in login in an
// allowed role.
// FakeDb does NOT model concurrency, real timeouts, or the real Resend. Nothing here can send mail.
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { makeHarness, invoice, Harness, SVC, CRON } from "../../_shared/__tests__/helpers/edgeHarness.ts";
import { cleanupMutants, writeMutant } from "../../_shared/__tests__/helpers/mutate.ts";

vi.mock("https://esm.sh/@supabase/supabase-js@2.45.0", () => ({
  createClient: () => (globalThis as any).__fakeSupa,
}));

const b64u = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (p: Record<string, unknown>) => `${b64u({ alg: "HS256", typ: "JWT" })}.${b64u(p)}.c2ln`;
// Shaped like the real thing: the vault key is a service_role JWT that is NOT byte-equal to the function's env key (SVC).
const VAULT_JWT = jwt({ iss: "supabase", ref: "ntkmjjfjlipdqxkykrtw", role: "service_role", exp: 4102444800 });
const ANON_JWT = jwt({ iss: "supabase", ref: "ntkmjjfjlipdqxkykrtw", role: "anon", exp: 4102444800 });

type Seat = { token: string; id: string; email: string; active?: boolean; roles: string[]; bannedUntil?: string | null };
const seat = (name: string, roles: string[], over: Partial<Seat> = {}): Seat =>
  ({ token: jwt({ sub: name, role: "authenticated", n: name }), id: `id-${name}`, email: `${name}@example.test`, active: true, roles, ...over });

let h: Harness;
const queued = {
  delivery_status: "queued", delivered_at: null, resend_id: null, delivery_attempts: 0,
  last_delivery_attempted_at: null, scheduled_send_at: "2026-11-11T16:00:00.000Z",
  stripe_payment_url: "https://pay.example/x", stripe_link_amount: 600, pending_past_due_notice: false,
};

function installSeats(seats: Seat[]) {
  h.db.tables.user_profile = seats.map((s) => ({ id: s.id, email: s.email, is_active: s.active !== false }));
  h.db.tables.functional_assignment = seats.flatMap((s) => s.roles.map((r) => ({ user_email: s.email, assigned_role: r })));
  h.db.auth.getUser = async (t: string) => {
    const s = seats.find((x) => x.token === t);
    return s ? { data: { user: { id: s.id, email: s.email, banned_until: s.bannedUntil ?? null } }, error: null }
             : { data: { user: null }, error: { message: "bad jwt" } } as any;
  };
}

const call = async (handler: (r: Request) => Promise<Response>, headers: Record<string, string>, body: unknown) => {
  const res = await handler(new Request("http://edge/send-invoices", {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
  }));
  return { status: res.status, body: await res.json() };
};
const writes = () => h.db.log.filter((e: any) => e.op === "update" || e.op === "insert");
const explicit = { invoice_id: "inv-1", force_real: true };

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  h = await makeHarness(() => import("../index.ts"), () => import("../../send-collections-reminders/index.ts"));
  h.db.tables.accounting_invoice = [invoice(queued)];
  h.db.tables.app_config = [{ key: "email_sandbox", value: "off" }]; // REAL sends, so a leak would be visible
  installSeats([]);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
afterAll(cleanupMutants);

describe("refused: nothing is read, claimed, written or emailed", () => {
  const refuse = async (headers: Record<string, string>, body: unknown = explicit) => {
    const before = writes().length;
    const r = await call(h.sendInvoices, headers, body);
    expect(r.status).toBe(401);
    expect(r.body).toEqual({ ok: false, error: "not allowed", code: "not_allowed" });
    expect(h.resendCalls).toHaveLength(0);
    expect(h.renderCalls).toHaveLength(0);
    expect(writes().length).toBe(before);
    expect(h.db.tables.accounting_invoice[0].delivery_status).toBe("queued");
  };

  it("the anon key (an anon-shaped JWT) posting a real single send, with confirm_resend", async () => {
    await refuse({ Authorization: `Bearer ${ANON_JWT}` }, { ...explicit, confirm_resend: true });
  });
  it("the anon key posting a reminder batch (invoice_ids)", async () => {
    await refuse({ Authorization: `Bearer ${ANON_JWT}` }, { invoice_ids: ["inv-1"], reminder: true, force_real: true, days_until_due: 1 });
  });
  it("no credential at all", async () => { await refuse({}); });
  it("a token Auth does not know", async () => { await refuse({ Authorization: `Bearer ${jwt({ sub: "ghost", role: "authenticated" })}` }); });
  it("a wrong sweep token with the anon key", async () => {
    await refuse({ Authorization: `Bearer ${ANON_JWT}` }, { cron_token: "wrong" });
  });
  it("a login whose profile is inactive", async () => {
    const s = seat("inactive", ["accounting_manager"], { active: false }); installSeats([s]);
    await refuse({ Authorization: `Bearer ${s.token}` });
  });
  it("a banned login", async () => {
    const s = seat("banned", ["app_manager"], { bannedUntil: "2126-01-01T00:00:00Z" }); installSeats([s]);
    await refuse({ Authorization: `Bearer ${s.token}` });
  });
  for (const role of ["placement_agent", "it_department", "home_director", "caregiver"]) {
    it(`a login whose primary role is ${role}`, async () => {
      const s = seat(role, [role]); installSeats([s]);
      await refuse({ Authorization: `Bearer ${s.token}` });
    });
  }
  it("a login with no functional role", async () => {
    const s = seat("norole", []); installSeats([s]);
    await refuse({ Authorization: `Bearer ${s.token}` });
  });
  it("a login with two role rows (ambiguous)", async () => {
    const s = seat("two", ["accounting_manager", "placement_agent"]); installSeats([s]);
    await refuse({ Authorization: `Bearer ${s.token}` });
  });
});

describe("accepted: the legitimate callers still send, exactly as before", () => {
  it("(d) each allowed role sends one invoice, once", async () => {
    for (const role of ["executive_director", "app_manager", "office_manager", "compliance_manager", "accounting_manager", "resident_services_coordinator"]) {
      h.db.tables.accounting_invoice = [invoice(queued)];
      h.db.tables.invoice_delivery_log = []; // else the function's own repeat-send guard (409) correctly stops the 2nd role
      const before = h.resendCalls.length;
      const s = seat(role, [role]); installSeats([s]);
      const r = await call(h.sendInvoices, { Authorization: `Bearer ${s.token}` }, explicit);
      expect(r.status, role).toBe(200);
      expect(r.body.ok, role).toBe(true);
      expect(r.body.sent, role).toBe(1);
      expect(h.resendCalls.length - before, role).toBe(1);
      // the sender is still labelled with the login, exactly as before the gate
      expect(r.body.actor_source).toBe("user");
      expect(r.body.sent_by_email).toBe(s.email);
    }
  });

  it("(c) the function's own service key (how send-collections-reminders calls it) sends and is labelled system_cron", async () => {
    const r = await call(h.sendInvoices, { Authorization: `Bearer ${SVC}` }, explicit);
    expect(r.status).toBe(200);
    expect(r.body.sent).toBe(1);
    expect(r.body.actor_source).toBe("system_cron");
    expect(h.resendCalls).toHaveLength(1);
  });

  it("(a)+(b) the sweep: vault service_role JWT (NOT byte-equal to the env key) + cron token sends the queued invoice", async () => {
    expect(VAULT_JWT).not.toBe(SVC);
    const r = await call(h.sendInvoices, { Authorization: `Bearer ${VAULT_JWT}` }, { cron_token: CRON });
    expect(r.status).toBe(200);
    expect(r.body.sent).toBe(1);
    expect(h.resendCalls).toHaveLength(1);
    // labelled exactly as the live sweep is labelled today (the gate did not change the labelling)
    expect(r.body.actor_source).toBe("unresolved");
  });

  it("(a) the sweep token alone sends the sweep too", async () => {
    const r = await call(h.sendInvoices, {}, { cron_token: CRON });
    expect(r.status).toBe(200);
    expect(r.body.sent).toBe(1);
  });

  it("(b) the vault service_role JWT without the sweep token still cannot run a BLANKET sweep (existing check, unchanged)", async () => {
    const r = await call(h.sendInvoices, { Authorization: `Bearer ${VAULT_JWT}` }, {});
    expect(r.status).toBe(401);
    expect(r.body.error).toBe("blanket sweep requires a valid cron_token");
    expect(h.resendCalls).toHaveLength(0);
  });

  it("(c) send-collections-reminders reaches send-invoices through the gate (real handler, own service key)", async () => {
    // Existing collections tests drive this whole path; here we only prove the hop is not refused.
    h.db.tables.accounting_invoice = [invoice({ ...queued, delivery_status: "sent", delivered_at: "2026-11-01T00:00:00Z", resend_id: "re_old" })];
    const r = await call(h.sendInvoices, { Authorization: `Bearer ${SVC}` }, { invoice_ids: ["inv-1"], force_real: true, reminder: true, days_until_due: 1 });
    expect(r.status).toBe(200);
    expect(r.body.reminder).toBe(true);
  });
});

describe("break the gate in the handler: the refusals above catch it", () => {
  const SRC = resolve(__dirname, "../index.ts");
  async function mutantHandler(find: string, replace: string, label: string) {
    const file = writeMutant(SRC, [[find, replace]], label);
    h = await makeHarness(() => import(/* @vite-ignore */ pathToFileURL(file).href), () => import("../../send-collections-reminders/index.ts"));
    h.db.tables.accounting_invoice = [invoice(queued)];
    h.db.tables.app_config = [{ key: "email_sandbox", value: "off" }];
    installSeats([]);
  }

  it("remove the gate refusal: the anon key sends a real invoice (so the tests above would fail)", async () => {
    await mutantHandler("if (!gate.ok) {", "if (false) {", "handler_no_refusal");
    const r = await call(h.sendInvoices, { Authorization: `Bearer ${ANON_JWT}` }, { ...explicit, confirm_resend: true });
    expect(r.status).toBe(200);
    expect(h.resendCalls).toHaveLength(1); // the leak the real handler does not have
  });

  it("pass the wrong service key to the gate: the function's own service key is refused (would break collections)", async () => {
    await mutantHandler("      serviceKey: SVC,\n", '      serviceKey: "x",\n', "handler_wrong_service_key");
    const r = await call(h.sendInvoices, { Authorization: `Bearer ${SVC}` }, explicit);
    expect(r.status).toBe(401);
  });

  it("pass the wrong sweep secret to the gate: the sweep token is refused (would break cron job 16's token)", async () => {
    await mutantHandler('Deno.env.get("INVOICE_SWEEP_CRON_TOKEN") ?? "",\n      lookupUser', 'Deno.env.get("NOPE") ?? "",\n      lookupUser', "handler_wrong_sweep");
    const r = await call(h.sendInvoices, {}, { cron_token: CRON });
    expect(r.status).toBe(401);
  });
});

// ════════════════════════════════════════════════════════════════════════════════════════════════════════════
// Review follow-up (PR #1253): four checks the first version did not pin, plus the no-mail deploy probes.
// Each check is a function over the module-level harness `h`, run on the REAL handler (must pass) and on a broken
// copy of index.ts (must FAIL), so the check is shown to bite and not merely to exist.
// ════════════════════════════════════════════════════════════════════════════════════════════════════════════
const TEST_ANON = "sb_publishable_test-anon-key-not-a-jwt"; // deliberately NOT jwt-shaped, so only the byte-equal check can catch it
const ZERO_UUID = "00000000-0000-0000-0000-000000000000";
// The harness env map has no SUPABASE_ANON_KEY (production has one). The handler reads env per request, so wrap it here
// instead of editing the shared harness every other test file uses.
function defineAnonKey() {
  const env = (globalThis as any).Deno.env;
  const orig = env.get;
  env.get = (k: string) => (k === "SUPABASE_ANON_KEY" ? TEST_ANON : orig(k));
}
const warned = () => ((console.warn as any).mock.calls as unknown[][]).map((c) => String(c[0]));
const INVOICE_TABLES = ["accounting_invoice", "app_config", "invoice_delivery_log", "billing_profile", "resident", "payer_alias"];
const invoiceReads = () => h.db.log.filter((e: any) => e.op === "select" && INVOICE_TABLES.includes(e.table));

const followUps: Record<string, () => Promise<void>> = {
  // 1. A login that Auth accepts, that has an ALLOWED role row, but no user_profile row, is refused (not treated as active).
  async missingProfileRefused() {
    h.db.tables.user_profile = [];
    h.db.tables.functional_assignment = [{ user_email: "ghost@example.test", assigned_role: "app_manager" }];
    h.db.auth.getUser = async () => ({ data: { user: { id: "id-ghost", email: "ghost@example.test", banned_until: null } }, error: null }) as any;
    const r = await call(h.sendInvoices, { Authorization: `Bearer ${jwt({ sub: "ghost", role: "authenticated" })}` }, explicit);
    expect(r.status).toBe(401);
    expect(h.resendCalls).toHaveLength(0);
    expect(warned().some((w) => w.includes("profile_inactive"))).toBe(true);
  },
  // 2. The apikey header is wired: the service key there is accepted; any other value is refused.
  async apikeyHeaderWiring() {
    const ok = await call(h.sendInvoices, { apikey: SVC }, explicit);
    expect(ok.status).toBe(200);
    expect(ok.body.sent).toBe(1);
    expect(h.resendCalls).toHaveLength(1);
    const bad = await call(h.sendInvoices, { apikey: "not-the-service-key" }, explicit);
    expect(bad.status).toBe(401);
    expect(h.resendCalls).toHaveLength(1); // still one: the refused call sent nothing
  },
  // 3. With SUPABASE_ANON_KEY defined (as in production), the byte-equal anon key is refused even if Auth would accept ANY
  //    token as an allowed, active login (the worst case). Not jwt-shaped, so the role-claim check cannot be what stops it.
  async anonKeyByteEqual() {
    defineAnonKey();
    const s = seat("worstcase", ["app_manager"]);
    installSeats([s]);
    h.db.auth.getUser = async () => ({ data: { user: { id: s.id, email: s.email, banned_until: null } }, error: null }) as any;
    const r = await call(h.sendInvoices, { Authorization: `Bearer ${TEST_ANON}` }, { ...explicit, confirm_resend: true });
    expect(r.status).toBe(401);
    expect(h.resendCalls).toHaveLength(0);
    expect(warned().some((w) => w.includes("anon_key"))).toBe(true);
  },
  // 4. A refusal reads no invoice (nor config, delivery log, profile, resident or payer): nothing past the gate ran.
  async refusalReadsNoInvoice() {
    const placement = seat("pa", ["placement_agent"]);
    installSeats([placement]);
    for (const headers of [{ Authorization: `Bearer ${ANON_JWT}` }, {}, { Authorization: `Bearer ${placement.token}` }]) {
      const r = await call(h.sendInvoices, headers as Record<string, string>, { ...explicit, confirm_resend: true });
      expect(r.status).toBe(401);
    }
    expect(invoiceReads()).toEqual([]);
    expect(h.resendCalls).toHaveLength(0);
  },
};

describe("review follow-up: the real handler passes each new check", () => {
  for (const [name, fn] of Object.entries(followUps)) it(name, fn);
});

describe("review follow-up: no-mail deploy probes (the zero-UUID invoice id matches nothing)", () => {
  it("an allowed login's session posting only the zero UUID gets 200 'nothing to send' and nothing is emailed", async () => {
    const s = seat("allowed", ["accounting_manager"]); installSeats([s]);
    const r = await call(h.sendInvoices, { Authorization: `Bearer ${s.token}` }, { invoice_id: ZERO_UUID });
    expect(r.status).toBe(200);
    expect(r.body.note).toBe("nothing to send");
    expect(r.body.sent).toBe(0);
    expect(h.resendCalls).toHaveLength(0);
    expect(h.renderCalls).toHaveLength(0);
    expect(writes()).toEqual([]);
    expect(h.db.tables.accounting_invoice[0].delivery_status).toBe("queued"); // the real queued invoice was not touched
  });
  it("a placement agent's session posting the same body gets 401", async () => {
    const s = seat("pa2", ["placement_agent"]); installSeats([s]);
    const r = await call(h.sendInvoices, { Authorization: `Bearer ${s.token}` }, { invoice_id: ZERO_UUID });
    expect(r.status).toBe(401);
    expect(r.body).toEqual({ ok: false, error: "not allowed", code: "not_allowed" });
    expect(h.resendCalls).toHaveLength(0);
  });
  it("the vault service_role JWT posting only the zero UUID passes the gate and still emails nothing", async () => {
    const r = await call(h.sendInvoices, { Authorization: `Bearer ${VAULT_JWT}` }, { invoice_id: ZERO_UUID });
    expect(r.status).toBe(200);
    expect(r.body.note).toBe("nothing to send");
    expect(h.resendCalls).toHaveLength(0);
  });
});

describe("KNOWN DEPENDENCY on verify_jwt (not a fix): an unsigned token is accepted if the gateway does not stop it", () => {
  it("an alg:none token claiming role service_role passes THIS gate, so the platform check (verify_jwt true) is what must refuse it", async () => {
    const unsigned = `${b64u({ alg: "none", typ: "JWT" })}.${b64u({ role: "service_role", ref: "ntkmjjfjlipdqxkykrtw" })}.`;
    const r = await call(h.sendInvoices, { Authorization: `Bearer ${unsigned}` }, { invoice_id: ZERO_UUID });
    expect(r.status).toBe(200); // reached the function and was accepted: nothing in the function can tell it is forged
    expect(r.body.note).toBe("nothing to send");
  });
});

describe("review follow-up: each new check fails when its guard is broken", () => {
  const SRC2 = resolve(__dirname, "../index.ts");
  async function broken(label: string, find: string, replace: string) {
    const file = writeMutant(SRC2, [[find, replace]], label);
    h = await makeHarness(() => import(/* @vite-ignore */ pathToFileURL(file).href), () => import("../../send-collections-reminders/index.ts"));
    h.db.tables.accounting_invoice = [invoice(queued)];
    h.db.tables.app_config = [{ key: "email_sandbox", value: "off" }];
    installSeats([]);
  }
  it("a missing profile treated as active is caught", async () => {
    await broken("m_profile", "active: prof?.is_active === true", "active: prof?.is_active !== false");
    await expect(followUps.missingProfileRefused()).rejects.toThrow();
  });
  it("an unwired apikey header is caught", async () => {
    await broken("m_apikey", 'apikey: (req.headers.get("apikey") ?? "").trim(),', 'apikey: "",');
    await expect(followUps.apikeyHeaderWiring()).rejects.toThrow();
  });
  it("an unwired SUPABASE_ANON_KEY is caught", async () => {
    await broken("m_anon", 'anonKey: Deno.env.get("SUPABASE_ANON_KEY") ?? "",', 'anonKey: "",');
    await expect(followUps.anonKeyByteEqual()).rejects.toThrow();
  });
  it("an invoice read placed before the refusal is caught", async () => {
    await broken("m_read", "    if (!gate.ok) {", '    await supa.from("accounting_invoice").select("id").limit(1);\n    if (!gate.ok) {');
    await expect(followUps.refusalReadsNoInvoice()).rejects.toThrow();
  });
  it("the allowed-login probe is caught if a refusal replaces it (gate refusing everyone)", async () => {
    await broken("m_all", "    if (!gate.ok) {", "    if (true) {");
    const s = seat("allowed", ["accounting_manager"]); installSeats([s]);
    const r = await call(h.sendInvoices, { Authorization: `Bearer ${s.token}` }, { invoice_id: ZERO_UUID });
    expect(r.status).toBe(401); // the mutant refuses an allowed login: the probe "200 nothing to send" would fail
  });
});
