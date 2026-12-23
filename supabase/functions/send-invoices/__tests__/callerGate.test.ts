// The caller gate on the REAL send-invoices handler (FakeDb behind supabase-js, Resend and Stripe stubbed).
//
// PROVEN WHEN: with a queued, due invoice in the database, a request from the anon key, from no credential, from the
// forged unsigned alg:none service_role token, from the vault service_role JWT without the sweep token, or from an
// inactive / banned / wrong-role login (compliance_manager included) reaches no invoice (HTTP 401, ZERO Resend calls,
// ZERO database writes), while the kept callers still pass: the function's own service key (send-collections-reminders)
// and a signed-in login in one of the five allowed roles. The sweep-token path is a blanket-sweep path; it is proven in
// the pure decision tests (_shared/__tests__/invoiceSendAuth.test.ts), NOT here.
//
// SAFETY RULE FOR THIS FILE: every request below names ONE invoice (a real stubbed one, or the zero UUID that matches
// nothing). No test here sends a blanket-sweep-shaped request, so none can start a sweep. FakeDb does NOT model
// concurrency, real timeouts, or the real Resend, and Resend is stubbed: nothing here can send mail.
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { makeHarness, invoice, Harness, SVC, CRON } from "../../_shared/__tests__/helpers/edgeHarness.ts";
import { cleanupMutants, writeMutant, type Mutation } from "../../_shared/__tests__/helpers/mutate.ts";

vi.mock("https://esm.sh/@supabase/supabase-js@2.45.0", () => ({
  createClient: () => (globalThis as any).__fakeSupa,
}));

const b64u = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (p: Record<string, unknown>) => `${b64u({ alg: "HS256", typ: "JWT" })}.${b64u(p)}.c2ln`;
// Shaped like the real thing: the vault key is a service_role JWT that is NOT byte-equal to the function's env key (SVC).
const VAULT_JWT = jwt({ iss: "supabase", ref: "ntkmjjfjlipdqxkykrtw", role: "service_role", exp: 4102444800 });
const ANON_JWT = jwt({ iss: "supabase", ref: "ntkmjjfjlipdqxkykrtw", role: "anon", exp: 4102444800 });
// The review's forged token: unsigned (alg none, empty signature) and claiming role service_role.
const FORGED = `${b64u({ alg: "none", typ: "JWT" })}.${b64u({ role: "service_role", ref: "ntkmjjfjlipdqxkykrtw" })}.`;
const ALLOWED = ["executive_director", "app_manager", "office_manager", "accounting_manager", "resident_services_coordinator"];
const ZERO_UUID = "00000000-0000-0000-0000-000000000000";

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
  h.db.auth.getUser = async (t?: string) => {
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
const explicit = { invoice_id: "inv-1", force_real: true }; // one named (stubbed) invoice
const probe = { invoice_id: ZERO_UUID };                    // matches nothing: the deploy probe body
const warned = () => ((console.warn as any).mock.calls as unknown[][]).map((c) => String(c[0]));

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  h = await makeHarness(() => import("../index.ts"), () => import("../../send-collections-reminders/index.ts"));
  h.db.tables.accounting_invoice = [invoice(queued)];
  h.db.tables.app_config = [{ key: "email_sandbox", value: "off" }, { key: "invoice_auto_send_paused", value: "false" }]; // REAL sends, so a leak would be visible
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
  it("a wrong sweep token with the anon key (single-invoice shape)", async () => {
    await refuse({ Authorization: `Bearer ${ANON_JWT}` }, { cron_token: "wrong", ...probe });
  });
  it("a login whose profile is inactive", async () => {
    const s = seat("inactive", ["accounting_manager"], { active: false }); installSeats([s]);
    await refuse({ Authorization: `Bearer ${s.token}` });
  });
  it("a banned login", async () => {
    const s = seat("banned", ["app_manager"], { bannedUntil: "2126-01-01T00:00:00Z" }); installSeats([s]);
    await refuse({ Authorization: `Bearer ${s.token}` });
  });
  for (const role of ["compliance_manager", "placement_agent", "it_department", "home_director", "caregiver"]) {
    it(`a login whose primary role is ${role}`, async () => {
      const s = seat(role, [role]); installSeats([s]);
      await refuse({ Authorization: `Bearer ${s.token}` });
    });
  }
  it("a login with no functional role", async () => {
    const s = seat("norole", []); installSeats([s]);
    await refuse({ Authorization: `Bearer ${s.token}` });
  });
  it("a login with two role rows (ambiguous), even when one is allowed", async () => {
    const s = seat("two", ["accounting_manager", "placement_agent"]); installSeats([s]);
    await refuse({ Authorization: `Bearer ${s.token}` });
  });
  it("a login with compliance_manager AND an allowed role (ambiguous)", async () => {
    const s = seat("cmplus", ["compliance_manager", "app_manager"]); installSeats([s]);
    await refuse({ Authorization: `Bearer ${s.token}` });
  });
});

describe("the forged and the vault tokens are refused (no acceptance on an unverified claim)", () => {
  it("the unsigned alg:none token claiming service_role is refused with 401 and the reason is invalid_token", async () => {
    const r = await call(h.sendInvoices, { Authorization: `Bearer ${FORGED}` }, probe);
    expect(r.status).toBe(401);
    expect(r.body).toEqual({ ok: false, error: "not allowed", code: "not_allowed" });
    expect(warned().some((w) => w.includes("invalid_token"))).toBe(true);
    expect(h.resendCalls).toHaveLength(0);
    expect(writes()).toEqual([]);
  });
  it("the vault service_role JWT WITHOUT the sweep token is refused (it used to be accepted by claim)", async () => {
    const r = await call(h.sendInvoices, { Authorization: `Bearer ${VAULT_JWT}` }, probe);
    expect(r.status).toBe(401);
    expect(h.resendCalls).toHaveLength(0);
  });
  it("the sweep token on a request that NAMES an invoice is refused (a leaked token cannot force-send one)", async () => {
    const r = await call(h.sendInvoices, { Authorization: `Bearer ${VAULT_JWT}` }, { cron_token: CRON, ...probe });
    expect(r.status).toBe(401);
    expect(h.resendCalls).toHaveLength(0);
  });
});

describe("accepted: the kept callers still send, exactly as before", () => {
  it("(3) each of the five allowed roles sends one invoice, once, labelled with the login", async () => {
    for (const role of ALLOWED) {
      h.db.tables.accounting_invoice = [invoice(queued)];
      h.db.tables.invoice_delivery_log = []; // else the function's own repeat-send guard (409) correctly stops the 2nd role
      const before = h.resendCalls.length;
      const s = seat(role, [role]); installSeats([s]);
      const r = await call(h.sendInvoices, { Authorization: `Bearer ${s.token}` }, explicit);
      expect(r.status, role).toBe(200);
      expect(r.body.ok, role).toBe(true);
      expect(r.body.sent, role).toBe(1);
      expect(h.resendCalls.length - before, role).toBe(1);
      expect(r.body.actor_source).toBe("user");
      expect(r.body.sent_by_email).toBe(s.email);
    }
  });

  it("(2) the function's own service key (how send-collections-reminders calls it) sends and is labelled system_cron", async () => {
    const r = await call(h.sendInvoices, { Authorization: `Bearer ${SVC}` }, explicit);
    expect(r.status).toBe(200);
    expect(r.body.sent).toBe(1);
    expect(r.body.actor_source).toBe("system_cron");
    expect(h.resendCalls).toHaveLength(1);
  });

  it("(2) send-collections-reminders reaches send-invoices through the gate (reminder batch, own service key)", async () => {
    h.db.tables.accounting_invoice = [invoice({ ...queued, delivery_status: "sent", delivered_at: "2026-11-01T00:00:00Z", resend_id: "re_old" })];
    const r = await call(h.sendInvoices, { Authorization: `Bearer ${SVC}` }, { invoice_ids: ["inv-1"], force_real: true, reminder: true, days_until_due: 1 });
    expect(r.status).toBe(200);
    expect(r.body.reminder).toBe(true);
  });
});

// ════════════════════════════════════════════════════════════════════════════════════════════════════════════
// Checks run on the REAL handler (must pass) and on a broken copy of the code (must FAIL), so each is shown to bite.
// ════════════════════════════════════════════════════════════════════════════════════════════════════════════
const TEST_ANON = "sb_publishable_test-anon-key-not-a-jwt"; // deliberately NOT jwt-shaped, so only the byte-equal check can catch it
// The harness env map has no SUPABASE_ANON_KEY (production has one). The handler reads env per request, so wrap it here
// instead of editing the shared harness every other test file uses.
function defineAnonKey() {
  const env = (globalThis as any).Deno.env;
  const orig = env.get;
  env.get = (k: string) => (k === "SUPABASE_ANON_KEY" ? TEST_ANON : orig(k));
}
const INVOICE_TABLES = ["accounting_invoice", "app_config", "invoice_delivery_log", "billing_profile", "resident", "payer_alias"];
const invoiceReads = () => h.db.log.filter((e: any) => e.op === "select" && INVOICE_TABLES.includes(e.table));

const checks: Record<string, () => Promise<void>> = {
  // A login that Auth accepts, with an ALLOWED role row, but no user_profile row, is refused (not treated as active).
  async missingProfileRefused() {
    h.db.tables.user_profile = [];
    h.db.tables.functional_assignment = [{ user_email: "ghost@example.test", assigned_role: "app_manager" }];
    h.db.auth.getUser = async () => ({ data: { user: { id: "id-ghost", email: "ghost@example.test", banned_until: null } }, error: null }) as any;
    const r = await call(h.sendInvoices, { Authorization: `Bearer ${jwt({ sub: "ghost", role: "authenticated" })}` }, explicit);
    expect(r.status).toBe(401);
    expect(h.resendCalls).toHaveLength(0);
    expect(warned().some((w) => w.includes("profile_inactive"))).toBe(true);
  },
  // The `apikey` header is NOT a credential any more: the service key in it alone is refused; as a Bearer it is accepted.
  async apikeyIsNotACredential() {
    const viaApikey = await call(h.sendInvoices, { apikey: SVC }, probe);
    expect(viaApikey.status).toBe(401);
    expect(h.resendCalls).toHaveLength(0);
    const viaBearer = await call(h.sendInvoices, { Authorization: `Bearer ${SVC}` }, probe);
    expect(viaBearer.status).toBe(200);
    expect(viaBearer.body.note).toBe("nothing to send");
    expect(h.resendCalls).toHaveLength(0);
  },
  // With SUPABASE_ANON_KEY defined (as in production), the byte-equal anon key is refused even if Auth would accept ANY token.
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
  // A refusal reads no invoice (nor config, delivery log, profile, resident or payer): nothing past the gate ran.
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
  // compliance_manager may NOT send or resend: a real single send is refused and nothing is emailed.
  async complianceManagerRefused() {
    const s = seat("cm", ["compliance_manager"]); installSeats([s]);
    const r = await call(h.sendInvoices, { Authorization: `Bearer ${s.token}` }, { ...explicit, confirm_resend: true });
    expect(r.status).toBe(401);
    expect(h.resendCalls).toHaveLength(0);
    expect(writes()).toEqual([]);
    expect(warned().some((w) => w.includes("role_not_allowed"))).toBe(true);
  },
  // The sweep token does not open a request that names an invoice (zero UUID: a pass would only say "nothing to send").
  async tokenDoesNotOpenNamedInvoice() {
    const r = await call(h.sendInvoices, { Authorization: `Bearer ${VAULT_JWT}` }, { cron_token: CRON, ...probe });
    expect(r.status).toBe(401);
    expect(h.resendCalls).toHaveLength(0);
  },
  // The forged token is refused (nothing is accepted on a claim).
  async forgedTokenRefused() {
    const r = await call(h.sendInvoices, { Authorization: `Bearer ${FORGED}` }, probe);
    expect(r.status).toBe(401);
    expect(h.resendCalls).toHaveLength(0);
  },
};

describe("the real handler passes each check", () => {
  for (const [name, fn] of Object.entries(checks)) it(name, fn);
});

describe("no-mail deploy probes (the zero UUID matches nothing, so even a failed deploy sends nothing)", () => {
  it("an allowed login's session posting only the zero UUID gets 200 'nothing to send' and nothing is emailed", async () => {
    const s = seat("allowed", ["accounting_manager"]); installSeats([s]);
    const r = await call(h.sendInvoices, { Authorization: `Bearer ${s.token}` }, probe);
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
    const r = await call(h.sendInvoices, { Authorization: `Bearer ${s.token}` }, probe);
    expect(r.status).toBe(401);
    expect(r.body).toEqual({ ok: false, error: "not allowed", code: "not_allowed" });
    expect(h.resendCalls).toHaveLength(0);
  });
  it("a compliance manager's session posting the same body gets 401", async () => {
    const s = seat("cm2", ["compliance_manager"]); installSeats([s]);
    const r = await call(h.sendInvoices, { Authorization: `Bearer ${s.token}` }, probe);
    expect(r.status).toBe(401);
    expect(h.resendCalls).toHaveLength(0);
  });
  it("the function's own service key posting only the zero UUID gets 200 'nothing to send'", async () => {
    const r = await call(h.sendInvoices, { Authorization: `Bearer ${SVC}` }, probe);
    expect(r.status).toBe(200);
    expect(r.body.note).toBe("nothing to send");
    expect(h.resendCalls).toHaveLength(0);
  });
});

describe("each check fails when its guard is broken", () => {
  const INDEX = resolve(__dirname, "../index.ts");
  const SHARED = resolve(__dirname, "../../_shared/invoiceSendAuth.ts");
  async function load(file: string) {
    h = await makeHarness(() => import(/* @vite-ignore */ pathToFileURL(file).href), () => import("../../send-collections-reminders/index.ts"));
    h.db.tables.accounting_invoice = [invoice(queued)];
    h.db.tables.app_config = [{ key: "email_sandbox", value: "off" }, { key: "invoice_auto_send_paused", value: "false" }];
    installSeats([]);
  }
  const brokenIndex = (label: string, ...m: Mutation[]) => load(writeMutant(INDEX, m, label));
  /** index.ts pointed at a MUTATED copy of invoiceSendAuth.ts (the shared decision), to break the seat list itself. */
  async function brokenShared(label: string, ...m: Mutation[]) {
    const shared = writeMutant(SHARED, m, label + "_shared");
    await load(writeMutant(INDEX, [['from "../_shared/invoiceSendAuth.ts"', `from "${pathToFileURL(shared).href}"`]], label + "_index"));
  }

  it("remove the gate refusal: the anon key sends a real invoice", async () => {
    await brokenIndex("h_no_refusal", ["    if (!gate.ok) {", "    if (false) {"]);
    const r = await call(h.sendInvoices, { Authorization: `Bearer ${ANON_JWT}` }, { ...explicit, confirm_resend: true });
    expect(r.status).toBe(200);
    expect(h.resendCalls).toHaveLength(1); // the leak the real handler does not have
  });
  it("pass the wrong service key to the gate: the function's own service key is refused (would break collections)", async () => {
    await brokenIndex("h_wrong_svc", ["      serviceKey: SVC,\n", '      serviceKey: "x",\n']);
    const r = await call(h.sendInvoices, { Authorization: `Bearer ${SVC}` }, explicit);
    expect(r.status).toBe(401);
  });
  it("a missing profile treated as active is caught", async () => {
    await brokenIndex("h_profile", ["active: prof?.is_active === true", "active: prof?.is_active !== false"]);
    await expect(checks.missingProfileRefused()).rejects.toThrow();
  });
  it("accepting the apikey header as a bearer is caught", async () => {
    await brokenIndex("h_apikey", ['bearer: bearerToken(req.headers.get("Authorization")),', 'bearer: bearerToken(req.headers.get("Authorization")) || (req.headers.get("apikey") ?? "").trim(),']);
    await expect(checks.apikeyIsNotACredential()).rejects.toThrow();
  });
  it("an unwired SUPABASE_ANON_KEY is caught", async () => {
    await brokenIndex("h_anon", ['anonKey: Deno.env.get("SUPABASE_ANON_KEY") ?? "",', 'anonKey: "",']);
    await expect(checks.anonKeyByteEqual()).rejects.toThrow();
  });
  it("an invoice read placed before the refusal is caught", async () => {
    await brokenIndex("h_read", ["    if (!gate.ok) {", '    await supa.from("accounting_invoice").select("id").limit(1);\n    if (!gate.ok) {']);
    await expect(checks.refusalReadsNoInvoice()).rejects.toThrow();
  });
  it("treating every request as a blanket sweep (so the token opens a named invoice) is caught", async () => {
    await brokenIndex("h_blanket", ["blanketSweep: isBlanketSweepRequest(body),", "blanketSweep: true,"]);
    await expect(checks.tokenDoesNotOpenNamedInvoice()).rejects.toThrow();
  });
  it("the gate refusing everyone is caught by the allowed-login probe (200 expected)", async () => {
    await brokenIndex("h_all", ["    if (!gate.ok) {", "    if (true) {"]);
    const s = seat("allowed", ["accounting_manager"]); installSeats([s]);
    const r = await call(h.sendInvoices, { Authorization: `Bearer ${s.token}` }, probe);
    expect(r.status).toBe(401); // the mutant refuses an allowed login: the real probe's 200 would fail
  });
  it("ADDING compliance_manager to the seat list is caught (the break-it test for the role)", async () => {
    await brokenShared("h_cm", [`  "resident_services_coordinator",\n] as const;`, `  "resident_services_coordinator",\n  "compliance_manager",\n] as const;`]);
    await expect(checks.complianceManagerRefused()).rejects.toThrow();
  });
  it("accepting a service_role claim again is caught by the forged-token check", async () => {
    await brokenShared("h_claim", [`  if (claim === "service_role") return { ok: false, reason: "invalid_token" };\n`, `  if (claim === "service_role") return { ok: true, via: "signed_in_user" };\n`]);
    await expect(checks.forgedTokenRefused()).rejects.toThrow();
  });
});

describe("the handler does not ask for the apikey header or accept a claim", () => {
  it("index.ts never reads the apikey header into the gate", () => {
    const src = readFileSync(resolve(__dirname, "../index.ts"), "utf8");
    expect(src).not.toMatch(/apikey:\s*\(req\.headers/);
  });
});
