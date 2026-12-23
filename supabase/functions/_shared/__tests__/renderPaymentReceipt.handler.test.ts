// render-payment-receipt: the REAL handler (index.ts) driven end to end against a fake Supabase and a recording stand-in
// for pdf-lib. What this proves, per login: who is refused (and that nothing is read or sent for them), who gets a
// receipt, that a voided payment is still refused, that the split-check grouping is unchanged, that the email path sits
// behind the same gate and refuses while the sandbox is off, and that the drawn layout and receipt numbering are the
// same as on main at c20fede9 (golden hashes below, taken by running that handler on this same fixture).
//
// NOT proven here: real pdf-lib bytes (the library is not installed in this checkout, so draw calls are recorded
// instead), real auth-server behaviour, or the real can_use_billing_money_tables() (that is checked on live in the PR).

import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { createHash } from "node:crypto";
import { h, resetHarness, fixtureRows, IDS, SERVICE_KEY, ANON_KEY, USER, type Login } from "./helpers/receiptHarness.ts";
import { NOT_ALLOWED_BODY, EMAIL_NOT_ENABLED_BODY } from "../receiptAccess.ts";

vi.mock("https://esm.sh/@supabase/supabase-js@2.45.0", async () => ({ createClient: (await import("./helpers/receiptHarness.ts")).createClient }));
vi.mock("https://esm.sh/pdf-lib@1.17.1", async () => (await import("./helpers/receiptHarness.ts")).pdfLibModule);

const active = (id: string) => ({ id, is_active: true });
const LOGINS: Record<string, Login> = {
  [USER("u-acct")]: { id: "u-acct", profile: active("u-acct"), money: true },          // accounting_manager
  [USER("u-exec")]: { id: "u-exec", profile: active("u-exec"), money: true },          // executive_director / app_manager / office_manager
  [USER("u-pa")]: { id: "u-pa", profile: active("u-pa"), money: false },               // placement_agent
  [USER("u-tl")]: { id: "u-tl", profile: active("u-tl"), money: false },               // compliance_manager (Team Lead)
  [USER("u-noprofile")]: { id: "u-noprofile", profile: null, money: true },
  [USER("u-inactive")]: { id: "u-inactive", profile: { id: "u-inactive", is_active: false }, money: true },
  [USER("u-rpcerr")]: { id: "u-rpcerr", profile: active("u-rpcerr"), money: "error" },
  [USER("u-rpcnull")]: { id: "u-rpcnull", profile: active("u-rpcnull"), money: null },
  [USER("u-forged")]: { id: "u-forged", profile: active("u-forged"), money: true, authRejects: true },
};
const FINANCE = USER("u-acct");

let handler: (req: Request) => Promise<Response>;
const env: Record<string, string> = { SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY, SUPABASE_ANON_KEY: ANON_KEY, RESEND_API_KEY: "re_test" };

beforeAll(async () => {
  (globalThis as any).Deno = { env: { get: (k: string) => env[k] }, serve: (fn: any) => { handler = fn; } };
  (globalThis as any).fetch = async (url: string, init: any) => {
    h.fetches.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ id: "re_1" }), { status: 200 });
  };
  await import("../../render-payment-receipt/index.ts");
});
beforeEach(() => { resetHarness(); h.logins = LOGINS; h.rows = fixtureRows(); });

const call = async (body: unknown, token?: string | null, method = "POST") => {
  const res = await handler(new Request("https://x/functions/v1/render-payment-receipt", {
    method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: method === "POST" ? JSON.stringify(body) : undefined,
  }));
  return { res, json: method === "POST" ? await res.json() : null };
};
const serviceEvents = () => h.events.filter((e) => e.startsWith("service:") || e === "client:service");
const drawnText = () => h.ops.filter((o: any) => o[0] === "text").map((o: any) => o[1]);
const opsHash = () => createHash("sha256").update(JSON.stringify(h.ops)).digest("hex");

const REFUSED: [string, string | null][] = [
  ["no token", null],
  ["the public anon key", ANON_KEY],
  ["a publishable key", "sb_publishable_abc123"],
  ["a forged / expired user token", USER("u-forged")],
  ["a token the auth server has never heard of", USER("u-nobody")],
  ["a login with no profile", USER("u-noprofile")],
  ["an inactive login", USER("u-inactive")],
  ["the predicate erroring", USER("u-rpcerr")],
  ["the predicate returning null", USER("u-rpcnull")],
  ["a placement agent (non-finance seat)", USER("u-pa")],
  ["a Team Lead (non-finance seat)", USER("u-tl")],
];

describe("render-payment-receipt: who is refused", () => {
  for (const [label, token] of REFUSED) {
    it(`${label} → { ok:false, error:"not allowed" } at HTTP 200; the service-role client is never created`, async () => {
      for (const body of [
        { payment_id: IDS.P1 },
        { payment_id: IDS.P1, group_by_reference: true },
        { payment_id: IDS.P1, email_to: "someone@example.com" },
        { payment_id: "does-not-exist" },        // a refused caller must not learn whether a payment exists
        { payment_id: IDS.P4 },                  // ... or that it was voided
        {},                                      // ... or that payment_id was missing
      ]) {
        resetHarness();
        const { res, json } = await call(body, token);
        expect(res.status).toBe(200);
        expect(json).toEqual(NOT_ALLOWED_BODY);
        expect(serviceEvents()).toEqual([]);
        expect(h.fetches).toEqual([]);
        expect(h.ops).toEqual([]);
      }
    });
  }
  it("a refused caller's own client reads nothing but its own user_profile row", async () => {
    await call({ payment_id: IDS.P1 }, USER("u-pa"));
    expect(h.events.filter((e) => e.startsWith("caller:from:")).every((e) => e === "caller:from:user_profile")).toBe(true);
  });
});

describe("render-payment-receipt: who gets a receipt", () => {
  it("a finance seat gets the PDF; the caller's checks all happen before the service-role client exists", async () => {
    const { res, json } = await call({ payment_id: IDS.P1 }, FINANCE);
    expect(res.status).toBe(200);
    expect(json.ok).toBe(true);
    expect(json.receipt_no).toBe("RCPT-11111111");
    expect(json.filename).toBe("RCPT-11111111.pdf");
    expect(json.payment_ids).toEqual([IDS.P1]);
    expect(atob(json.pdf_base64).startsWith("%PDF")).toBe(true);
    const i = (e: string) => h.events.indexOf(e);
    expect(i("caller:getUser")).toBeGreaterThan(-1);
    expect(i("caller:rpc:can_use_billing_money_tables")).toBeGreaterThan(i("caller:from:user_profile"));
    expect(i("client:service")).toBeGreaterThan(i("caller:rpc:can_use_billing_money_tables"));
    expect(i("service:from:accounting_payment")).toBeGreaterThan(i("client:service"));
    expect(h.events.filter((e) => e.startsWith("caller:from:")).every((e) => e === "caller:from:user_profile")).toBe(true);
  });
  it("another finance seat (executive / office / app manager) is treated the same", async () => {
    expect((await call({ payment_id: IDS.P2 }, USER("u-exec"))).json.receipt_no).toBe("RCPT-22222222");
  });
  it("the receipt shows the resident, the payer, the facility with its #NN prefix stripped, and the amount", async () => {
    await call({ payment_id: IDS.P1 }, FINANCE);
    const text = drawnText();
    for (const s of ["RECEIPT", "Oak House", "Avery Testwood", "Kaiser", "LLC0005-INV-2026-0001", "$1,500.00", "Check #", "5551"]) expect(text, s).toContain(s);
    expect(text.some((t: string) => /^#05/.test(t))).toBe(false);
  });
});

describe("render-payment-receipt: what stays refused AFTER the gate", () => {
  it("a soft-deleted payment is still refused", async () => {
    const { res, json } = await call({ payment_id: IDS.P4 }, FINANCE);
    expect(res.status).toBe(200);
    expect(json).toEqual({ ok: false, error: "payment is voided" });
    expect(h.events).not.toContain("service:from:accounting_invoice");
    expect(h.events).not.toContain("service:from:resident");
    expect(h.ops).toEqual([]);
  });
  it("a soft-deleted payment is refused even when grouping is asked for", async () => {
    expect((await call({ payment_id: IDS.P4, group_by_reference: true }, FINANCE)).json).toEqual({ ok: false, error: "payment is voided" });
  });
  it("an unknown payment and a missing payment_id keep their messages", async () => {
    expect((await call({ payment_id: "no-such-id" }, FINANCE)).json).toEqual({ ok: false, error: "payment not found" });
    expect((await call({}, FINANCE)).json).toEqual({ ok: false, error: "payment_id required" });
  });
});

describe("render-payment-receipt: group_by_reference (split check)", () => {
  it("without the flag: one payment, one line", async () => {
    const { json } = await call({ payment_id: IDS.P1 }, FINANCE);
    expect(json.payment_ids).toEqual([IDS.P1]);
    expect(drawnText()).not.toContain("TOTAL");
  });
  it("with the flag: the anchor first, then live siblings of the SAME resident, reference and date - never a voided part, a card fee or another resident's payment", async () => {
    const { json } = await call({ payment_id: IDS.P1, group_by_reference: true }, FINANCE);
    expect(json.ok).toBe(true);
    expect(json.payment_ids).toEqual([IDS.P1, IDS.P2]);          // P3 voided, P5 other resident, P6 fee: all out
    expect(json.receipt_no).toBe("RCPT-11111111");               // numbered from the ANCHOR, as before
    const text = drawnText();
    expect(text).toContain("TOTAL");
    expect(text.filter((t: string) => t === "$2,000.00").length).toBeGreaterThanOrEqual(2);   // total row + amount received
    expect(text).toContain("LLC0005-INV-2026-0002");
  });
  it("a refused seat that asks for grouping gets 'not allowed' and no sibling is read", async () => {
    const { json } = await call({ payment_id: IDS.P1, group_by_reference: true }, USER("u-pa"));
    expect(json).toEqual(NOT_ALLOWED_BODY);
    expect(h.events).not.toContain("service:from:accounting_payment");
  });
});

describe("render-payment-receipt: layout and numbering unchanged from main@c20fede9", () => {
  // Golden prefixes: sha256 of every recorded draw call, produced by running the handler from main@c20fede9 on this fixture.
  // Re-taken 2026-12-15 only because the fixture resident was renamed (no handler change): the old fixture still
  // gave 004693d6d266cdcc / 4abe14ed0c3cf235 on the same handler, so these still pin the c20fede9 layout.
  it("single payment: same drawn operations", async () => {
    await call({ payment_id: IDS.P1 }, FINANCE);
    expect(h.ops.length).toBe(37);
    expect(opsHash().startsWith("df9ce01cd504543e")).toBe(true);
  });
  it("split check: same drawn operations", async () => {
    await call({ payment_id: IDS.P1, group_by_reference: true }, FINANCE);
    expect(h.ops.length).toBe(42);
    expect(opsHash().startsWith("ff6d50ab9f097634")).toBe(true);
  });
  it("receipt numbers are still RCPT- + the first 8 hex characters of the payment id", async () => {
    for (const [id, no] of [[IDS.P1, "RCPT-11111111"], [IDS.P2, "RCPT-22222222"], [IDS.P5, "RCPT-55555555"]] as const) {
      expect((await call({ payment_id: id }, FINANCE)).json.receipt_no).toBe(no);
    }
  });
});

describe("render-payment-receipt: the email path", () => {
  const EMAIL = { payment_id: IDS.P1, email_to: "family@example.com" };
  it("sits behind the same gate: a refused seat gets 'not allowed', nothing is read, nothing is sent", async () => {
    h.rows.app_config = [{ key: "email_sandbox", value: "on" }];
    for (const tok of [null, ANON_KEY, USER("u-pa"), USER("u-tl"), USER("u-inactive")]) {
      resetHarness();
      expect((await call(EMAIL, tok)).json).toEqual(NOT_ALLOWED_BODY);
      expect(serviceEvents()).toEqual([]);
      expect(h.fetches).toEqual([]);
    }
  });
  it("sandbox OFF (live, approved 2026-12-14 for TKT-01080) → sent to the address typed, bookkeeping BCC'd, not marked sandbox", async () => {
    h.rows.app_config = [{ key: "email_sandbox", value: "off" }];
    const { res, json } = await call(EMAIL, FINANCE);
    expect(res.status).toBe(200);
    expect(json).toMatchObject({ ok: true, sent: true, sandboxed: false, to: ["family@example.com"] });
    expect(h.fetches).toHaveLength(1);
    expect(h.fetches[0].body.to).toEqual(["family@example.com"]);
    expect(h.fetches[0].body.bcc).toEqual(["ninaj1984@gmail.com", "reputationanalysts@gmail.com"]);
    expect(h.fetches[0].body.subject.startsWith("[SANDBOX]")).toBe(false);
  });
  it("sandbox ON → the receipt goes to the bookkeeping inboxes, not to the address typed", async () => {
    h.rows.app_config = [{ key: "email_sandbox", value: "on" }];
    const { json } = await call(EMAIL, FINANCE);
    expect(json).toMatchObject({ ok: true, sent: true, sandboxed: true });
    expect(h.fetches).toHaveLength(1);
    expect(h.fetches[0].url).toBe("https://api.resend.com/emails");
    expect(h.fetches[0].body.to).toEqual(["ninaj1984@gmail.com", "reputationanalysts@gmail.com"]);
    expect(h.fetches[0].body.to).not.toContain("family@example.com");
    expect(h.fetches[0].body.subject.startsWith("[SANDBOX]")).toBe(true);
  });
  it("no email_sandbox row at all is read as sandbox ON (the existing default), never as live", async () => {
    h.rows.app_config = [];
    const { json } = await call(EMAIL, FINANCE);
    expect(json).toMatchObject({ ok: true, sent: true, sandboxed: true });
    expect(h.fetches[0].body.to).toEqual(["ninaj1984@gmail.com", "reputationanalysts@gmail.com"]);
  });
  it("a malformed address is still rejected up front, and a plain render does not touch app_config or Resend", async () => {
    h.rows.app_config = [{ key: "email_sandbox", value: "on" }];
    expect((await call({ payment_id: IDS.P1, email_to: "not-an-email" }, FINANCE)).json).toEqual({ ok: false, error: "A valid recipient email is required" });
    resetHarness();
    await call({ payment_id: IDS.P1 }, FINANCE);
    expect(h.events).not.toContain("service:from:app_config");
    expect(h.fetches).toEqual([]);
  });
});

describe("render-payment-receipt: the browser preflight", () => {
  it("OPTIONS answers without creating any client", async () => {
    const res = await handler(new Request("https://x/functions/v1/render-payment-receipt", { method: "OPTIONS" }));
    expect(res.status).toBe(200);
    expect(h.events).toEqual([]);
  });
});
