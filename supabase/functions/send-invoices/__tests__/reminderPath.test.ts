// Runs the REAL send-invoices handler (../index.ts) against an in-memory fake
// of the Supabase client and a stubbed fetch (Resend, render-invoice-pdf).
// The fake evaluates the PostgREST filters the function builds — including
// the nested or()/and() strings of the sweep query and the claim — so the
// "simulated sweep" below selects rows with the function's own filter.
//
// What it pins (the 10/20 duplicate-email bug):
//   - a reminder on a 'sent' invoice leaves it 'sent' (success AND failure),
//   - exactly one invoice_delivery_log row per reminder send,
//   - the blanket sweep, run after the 15-minute stale window, selects zero
//     rows for it and emails nothing,
//   - the stale-'sending' retry skips an invoice already delivered once,
//   - the normal (non-reminder) send path still writes 'sent'.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("https://esm.sh/@supabase/supabase-js@2.45.0", () => ({
  createClient: () => (globalThis as any).__fakeSupa,
}));

// ── PostgREST filter evaluation ──────────────────────────────────────────────
type Row = Record<string, any>;

function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { out.push(cur); cur = ""; continue; }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

function cmp(a: any, b: any): number {
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
}

function evalCond(row: Row, cond: string): boolean {
  const m = cond.match(/^(and|or)\((.*)\)$/);
  if (m) {
    const parts = splitTop(m[2]);
    return m[1] === "and" ? parts.every((p) => evalCond(row, p)) : parts.some((p) => evalCond(row, p));
  }
  const i1 = cond.indexOf("."), i2 = cond.indexOf(".", i1 + 1);
  const col = cond.slice(0, i1), op = cond.slice(i1 + 1, i2), val = cond.slice(i2 + 1);
  const v = row[col];
  switch (op) {
    case "eq": return v != null && String(v) === val;
    case "neq": return v != null && String(v) !== val;
    case "lt": return v != null && cmp(v, val) < 0;
    case "lte": return v != null && cmp(v, val) <= 0;
    case "is": return val === "null" ? v == null : String(v) === val;
    default: throw new Error("unsupported op " + op);
  }
}

// ── Fake Supabase client ─────────────────────────────────────────────────────
class Query {
  private filters: Array<(r: Row) => boolean> = [];
  private mode: "select" | "update" | "insert" = "select";
  private patch: Row | null = null;
  private rows: Row[] | null = null;
  private max = Infinity;
  private returning = false;
  constructor(private db: FakeDb, private table: string) {}
  select(_cols?: string) { if (this.mode !== "select") this.returning = true; return this; }
  update(p: Row) { this.mode = "update"; this.patch = p; return this; }
  insert(r: Row | Row[]) { this.mode = "insert"; this.rows = Array.isArray(r) ? r : [r]; return this; }
  eq(c: string, v: any) { this.filters.push((r) => r[c] != null && String(r[c]) === String(v)); return this; }
  in(c: string, vs: any[]) { this.filters.push((r) => vs.map(String).includes(String(r[c]))); return this; }
  or(expr: string) { this.filters.push((r) => evalCond(r, `or(${expr})`)); return this; }
  order() { return this; }
  limit(n: number) { this.max = n; return this; }
  async maybeSingle() { const { data } = this.run(); return { data: data?.[0] ?? null, error: null }; }
  async single() { const { data } = this.run(); return { data: data?.[0] ?? null, error: data?.[0] ? null : { message: "no rows" } }; }
  then(res: any, rej: any) { try { res(this.run()); } catch (e) { rej(e); } }
  private run(): { data: Row[] | null; error: any } {
    const t = (this.db.tables[this.table] ??= []);
    if (this.mode === "insert") {
      for (const r of this.rows!) t.push({ ...r, _seq: this.db.seq++ });
      return { data: null, error: null };
    }
    const hit = t.filter((r) => this.filters.every((f) => f(r)));
    if (this.mode === "update") {
      for (const r of hit) Object.assign(r, this.patch);
      return { data: this.returning ? hit.map((r) => ({ id: r.id })) : null, error: null };
    }
    if (this.table === "accounting_invoice") this.db.invoiceSelects.push(hit.slice(0, this.max).map((r) => r.id));
    return { data: hit.slice(0, this.max).map((r) => ({ ...r })), error: null };
  }
}

class FakeDb {
  tables: Record<string, Row[]> = {};
  seq = 1;
  invoiceSelects: string[][] = [];
  from(t: string) { return new Query(this, t); }
  auth = { getUser: async () => ({ data: { user: null }, error: { message: "not a user" } }) };
  storage = { from: () => ({ download: async () => ({ data: new Blob([new Uint8Array([37, 80, 68, 70])]), error: null }) }) };
}

// ── Harness ──────────────────────────────────────────────────────────────────
const SVC = "service-key";
const CRON = "cron-token";
const T0 = new Date("2026-10-28T16:20:00.000Z");

let db: FakeDb;
let handler: (req: Request) => Promise<Response>;
let resendCalls: any[];
let resendFails: boolean;

function sentInvoice(over: Row = {}): Row {
  return {
    id: "inv-1", number: "LLC0005-INV-2026-0099", llc_id: "LLC-0005",
    resident_id: "res-1", payer_alias_id: "pa-1", billing_profile_id: "bp-1", facility_id: "fac-1",
    balance: 600, total: 600, due_date: "2026-11-04",
    delivery_status: "sent", delivery_attempts: 1,
    delivered_at: "2026-10-01T17:00:00.000Z", resend_id: "re_original",
    last_delivery_attempted_at: "2026-10-01T16:59:00.000Z",
    scheduled_send_at: null, pending_past_due_notice: false,
    delivery_email: null, pdf_url: "inv-1.pdf",
    stripe_payment_url: "https://pay.example/x", stripe_link_amount: 600,
    ...over,
  };
}

async function call(body: Row) {
  const res = await handler(new Request("http://edge/send-invoices", {
    method: "POST",
    headers: { Authorization: `Bearer ${SVC}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }));
  return res.json();
}

const reminderCall = () => call({ invoice_ids: ["inv-1"], reminder: true, days_until_due: 7, force_real: false });
const sweepCall = () => call({ cron_token: CRON });
const inv1 = () => db.tables.accounting_invoice.find((r) => r.id === "inv-1")!;
const logRows = () => (db.tables.invoice_delivery_log ?? []).filter((r) => r.invoice_id === "inv-1");

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  db = new FakeDb();
  (globalThis as any).__fakeSupa = db;
  db.tables = {
    accounting_invoice: [sentInvoice()],
    app_config: [{ key: "email_sandbox", value: "off" }],
    payer_alias: [{ id: "pa-1", canonical: "private_pay" }],
    billing_profile: [{ id: "bp-1", payer_email: "payer@example.com" }],
    resident: [{ id: "res-1", first_name: "Pat", last_name: "Doe" }],
    facility: [{ id: "fac-1", name: "#05 Oak House", facility_type: "rcfe" }],
    llc: [{ llc_id: "LLC-0005", hosted_checkout_enabled: false }],
  };
  resendCalls = [];
  resendFails = false;
  vi.stubGlobal("fetch", async (url: string, init: any) => {
    if (String(url).includes("render-invoice-pdf")) return new Response(JSON.stringify({ path: "inv-1.pdf" }));
    if (String(url).includes("api.resend.com")) {
      resendCalls.push(JSON.parse(init.body));
      return resendFails
        ? new Response(JSON.stringify({ statusCode: 422, name: "validation_error", message: "Invalid `to` field." }), { status: 422 })
        : new Response(JSON.stringify({ id: `re_${resendCalls.length}` }));
    }
    throw new Error("unexpected fetch " + url);
  });
  (globalThis as any).Deno = {
    env: { get: (k: string) => ({ SUPABASE_URL: "http://edge", SUPABASE_SERVICE_ROLE_KEY: SVC, RESEND_API_KEY: "re_key", INVOICE_SWEEP_CRON_TOKEN: CRON } as Row)[k] },
    serve: (h: any) => { handler = h; },
  };
  vi.resetModules();
  await import("../index.ts");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// ── Tests ────────────────────────────────────────────────────────────────────
describe("send-invoices reminder path", () => {
  it("a reminder on a 'sent' invoice leaves it 'sent', logs one row, and the sweep selects nothing", async () => {
    const out = await reminderCall();
    expect(out.results[0]).toMatchObject({ status: "sent", reminder: true });
    expect(resendCalls).toHaveLength(1);
    expect(resendCalls[0].subject).toMatch(/^Reminder: invoice/);

    const row = inv1();
    expect(row.delivery_status).toBe("sent");
    expect(row.delivery_attempts).toBe(1);
    expect(row.delivered_at).toBe("2026-10-01T17:00:00.000Z"); // reminder is not a delivery
    expect(row.resend_id).toBe("re_original");
    expect(logRows()).toHaveLength(1);
    expect(logRows()[0].resend_id).toBe("re_1");

    // 16 minutes later: past the 15-minute stale window the old code fell into.
    vi.setSystemTime(new Date(T0.getTime() + 16 * 60 * 1000));
    db.invoiceSelects = [];
    const sweep = await sweepCall();
    expect(sweep.note).toBe("nothing to send");
    expect(db.invoiceSelects[0]).toEqual([]);
    expect(resendCalls).toHaveLength(1);
    expect(logRows()).toHaveLength(1);
  });

  it("a FAILED reminder also restores 'sent', writes no 'failed', and the sweep selects nothing", async () => {
    resendFails = true;
    const out = await reminderCall();
    expect(out.results[0].status).toBe("failed");

    const row = inv1();
    expect(row.delivery_status).toBe("sent");
    expect(row.delivery_attempts).toBe(1);
    expect(row.last_delivery_error ?? null).toBeNull();
    expect(logRows()).toHaveLength(1);
    expect(logRows()[0].error).toMatch(/Invalid `to` field/);

    vi.setSystemTime(new Date(T0.getTime() + 16 * 60 * 1000));
    db.invoiceSelects = [];
    resendFails = false;
    const sweep = await sweepCall();
    expect(sweep.note).toBe("nothing to send");
    expect(db.invoiceSelects[0]).toEqual([]);
    expect(resendCalls).toHaveLength(1);
  });

  it("restores whatever status the invoice had (e.g. 'manual_delivered', attempts 3)", async () => {
    Object.assign(inv1(), { delivery_status: "manual_delivered", delivery_attempts: 3 });
    await reminderCall();
    expect(inv1().delivery_status).toBe("manual_delivered");
    expect(inv1().delivery_attempts).toBe(3);
  });

  it("a reminder with no resolvable address does not park the invoice", async () => {
    db.tables.billing_profile[0].payer_email = null;
    const out = await reminderCall();
    expect(out.results[0].status).toBe("no_recipient");
    expect(inv1().delivery_status).toBe("sent");
    expect(resendCalls).toHaveLength(0);
  });

  it("a past-due notice sent with reminder:true keeps the normal path", async () => {
    inv1().pending_past_due_notice = true;
    await reminderCall();
    expect(inv1().delivery_status).toBe("sent");
    expect(inv1().resend_id).toBe("re_1");
    expect(inv1().pending_past_due_notice).toBe(false);
  });
});

describe("send-invoices normal path (unchanged)", () => {
  it("an explicit non-reminder send writes 'sent' with a new delivered_at and resend_id", async () => {
    Object.assign(inv1(), { delivery_status: "queued", delivered_at: null, resend_id: null });
    const out = await call({ invoice_ids: ["inv-1"] });
    expect(out.results[0].status).toBe("sent");
    expect(inv1().delivery_status).toBe("sent");
    expect(inv1().resend_id).toBe("re_1");
    expect(inv1().delivered_at).toBe(T0.toISOString());
    expect(logRows()).toHaveLength(1);
  });

  it("an explicit non-reminder send that fails is still marked 'failed'", async () => {
    resendFails = true;
    Object.assign(inv1(), { delivery_status: "queued", delivered_at: null, resend_id: null });
    await call({ invoice_ids: ["inv-1"] });
    expect(inv1().delivery_status).toBe("failed");
  });
});

describe("blanket sweep stale-'sending' retry", () => {
  const stale = { delivery_status: "sending", last_delivery_attempted_at: "2026-10-28T16:00:00.000Z" };

  it("skips a stuck 'sending' invoice that was already delivered (delivered_at + resend_id)", async () => {
    Object.assign(inv1(), stale);
    const sweep = await sweepCall();
    expect(sweep.note).toBe("nothing to send");
    expect(resendCalls).toHaveLength(0);
    expect(inv1().delivery_status).toBe("sending");
  });

  it("still retries a stuck 'sending' invoice that was never delivered", async () => {
    Object.assign(inv1(), stale, { delivered_at: null, resend_id: null });
    const sweep = await sweepCall();
    expect(sweep.sent).toBe(1);
    expect(inv1().delivery_status).toBe("sent");
  });

  it("still sends a due 'queued' invoice", async () => {
    Object.assign(inv1(), { delivery_status: "queued", scheduled_send_at: "2026-10-28T16:00:00.000Z", delivered_at: null, resend_id: null });
    const sweep = await sweepCall();
    expect(sweep.sent).toBe(1);
  });
});
