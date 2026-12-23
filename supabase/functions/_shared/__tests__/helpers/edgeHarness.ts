// Loads real edge-function handlers (send-invoices, send-collections-reminders)
// into vitest with a FakeDb behind supabase-js and a stubbed fetch.
// See fakeSupabase.ts: this does NOT model concurrency.
//
// Each test file must hoist its own mock of the remote import:
//   vi.mock("https://esm.sh/@supabase/supabase-js@2.45.0", () => ({
//     createClient: () => (globalThis as any).__fakeSupa }));
import { vi } from "vitest";
import { FakeDb, Row } from "./fakeSupabase.ts";

export const SVC = "service-key";
export const CRON = "cron-token";

export type Handler = (req: Request) => Promise<Response>;

export interface Harness {
  db: FakeDb;
  sendInvoices: Handler;
  collections: Handler;
  resendCalls: any[];
  // Resend behavior per call: false/undefined = accept, true = reject (429),
  // "throw" = network error, "badjson" = HTTP 200 with a non-JSON body.
  resendRejects: (payload: any, n: number) => boolean | "throw" | "badjson";
  // Full control of one reply (wins over resendRejects): return a Response,
  // "throw" for a network error/abort, or null to fall through.
  resendReply: (payload: any, n: number) => Response | "throw" | null;
  // Idempotency-Key header of each Resend request, in order (null if absent).
  resendKeys: (string | null)[];
  // Control the render-invoice-pdf call per invoice (n = 1-based render count):
  // null = the normal { path } reply; a Response to return; "throw-timeout" to
  // simulate AbortSignal.timeout firing (a DOMException named "TimeoutError").
  // AbortSignal.timeout uses real timers, which the Date-only fake clock does
  // not advance, so a timeout is simulated here rather than waited out.
  renderReply: (n: number) => Response | "throw-timeout" | null;
  // Payloads of each render-invoice-pdf call, in order.
  renderCalls: any[];
  // Control the Stripe calls (price + payment_link). null = a canned success;
  // a Response to return; "throw-timeout" to simulate AbortSignal.timeout.
  // Only fires when resolveStripeKey resolves (env has a key for the llc) AND
  // the invoice needs a link (no stripe_payment_url or a changed amount).
  stripeReply: (url: string, n: number) => Response | "throw-timeout" | null;
  stripeCalls: string[];
  // Emails the emulated Resend actually accepted as NEW sends (replays of a
  // stored key are not counted). This is what reached a payer.
  delivered: any[];
  // ASSUMED Resend idempotency behavior (resend.com docs were unreachable from
  // this environment, so this is NOT verified): same key + same body -> the
  // stored original response, no new email; same key + different body -> 409
  // invalid_idempotent_request. Only accepted (2xx) sends are stored.
  resendIdempotency: boolean;
  // Override what the collections function gets back from send-invoices.
  sendInvoicesOverride: null | ((body: any) => Promise<Response>);
  callSendInvoices: (body: Row) => Promise<any>;
  callCollections: (body: Row) => Promise<any>;
  sweep: () => Promise<any>;
}

export function baseTables(): Record<string, Row[]> {
  return {
    accounting_invoice: [],
    app_config: [{ key: "email_sandbox", value: "off" }, { key: "invoice_auto_send_paused", value: "false" }],
    payer_alias: [{ id: "pa-1", canonical: "private_pay", collections_track: "private_pay" }],
    billing_profile: [{ id: "bp-1", payer_email: "payer@example.com" }],
    resident: [{ id: "res-1", first_name: "Pat", last_name: "Doe" }],
    facility: [{ id: "fac-1", name: "#05 Oak House", facility_type: "rcfe" }],
    llc: [{ llc_id: "LLC-0005", hosted_checkout_enabled: false }],
    collections_cadence: [{ track: "private_pay", pre_due_days: [7, 1], pre_due_days_reliable: [1], pre_due_auto_send: true, pre_due_auto_send_from: "2026-01-01", enabled: true }],
    collections_reminder_log: [],
    invoice_delivery_log: [],
    system_alert: [],
  };
}

export function invoice(over: Row = {}): Row {
  return {
    id: "inv-1", number: "LLC0005-INV-2026-0099", llc_id: "LLC-0005",
    resident_id: "res-1", payer_alias_id: "pa-1", billing_profile_id: "bp-1", facility_id: "fac-1",
    balance: 600, total: 600, status: "open", is_soft_deleted: false, voided_at: null,
    due_date: "2026-11-04", collections_hold_until: null,
    delivery_status: "sent", delivery_attempts: 1,
    delivered_at: "2026-10-01T17:00:00.000Z", resend_id: "re_original",
    last_delivery_attempted_at: "2026-10-01T16:59:00.000Z",
    scheduled_send_at: null, pending_past_due_notice: false,
    delivery_email: null, pdf_url: "inv.pdf",
    stripe_payment_url: "https://pay.example/x", stripe_link_amount: 600,
    ...over,
  };
}

async function load(importer: () => Promise<unknown>): Promise<Handler> {
  let h: Handler | null = null;
  (globalThis as any).Deno.serve = (fn: Handler) => { h = fn; };
  await importer();
  if (!h) throw new Error("handler not registered");
  return h;
}

export async function makeHarness(
  importSendInvoices: () => Promise<unknown>,
  importCollections: () => Promise<unknown>,
): Promise<Harness> {
  const db = new FakeDb();
  db.tables = baseTables();
  // Live: system_alert_open_context_key_uidx (context_key) WHERE resolved_at IS NULL
  db.uniques.push({ table: "system_alert", cols: ["context_key"], where: (r) => r.resolved_at == null && r.context_key != null, name: "system_alert_open_context_key_uidx" });
  db.defaults = {
    invoice_delivery_log: () => ({ sent_at: new Date().toISOString() }),
    collections_reminder_log: () => ({ created_at: new Date().toISOString() }),
  };
  // Same resolution order as the live RPC: first non-blank, trimmed, lowercased.
  db.rpcs.collections_invoice_recipient = ({ p_invoice_id }: any) => {
    const inv = db.tables.accounting_invoice.find((r) => r.id === p_invoice_id);
    if (!inv) return null;
    const bp = db.tables.billing_profile.find((r) => r.id === inv.billing_profile_id) ?? {};
    const pa = db.tables.payer_alias.find((r) => r.id === inv.payer_alias_id) ?? {};
    const res = db.tables.resident.find((r) => r.id === inv.resident_id) ?? {};
    const pick = [inv.delivery_email, bp.billing_contact_email, bp.payer_email, pa.invoice_email, res.responsible_party_email]
      .map((v) => (typeof v === "string" ? v.trim() : v)).find((v) => v);
    return pick ? String(pick).toLowerCase() : null;
  };
  db.rpcs.collections_payer_is_reliable = () => false;
  (globalThis as any).__fakeSupa = db;

  const h: Harness = {
    db,
    sendInvoices: null as any,
    collections: null as any,
    resendCalls: [],
    resendRejects: () => false,
    resendReply: () => null,
    resendKeys: [],
    renderReply: () => null,
    renderCalls: [],
    stripeReply: () => null,
    stripeCalls: [],
    delivered: [],
    resendIdempotency: true,
    sendInvoicesOverride: null,
    callSendInvoices: null as any,
    callCollections: null as any,
    sweep: null as any,
  };

  const post = (fn: () => Handler) => async (body: Row) => {
    const res = await fn()(new Request("http://edge/fn", {
      method: "POST",
      headers: { Authorization: `Bearer ${SVC}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }));
    return res.json();
  };

  const idemStore = new Map<string, { body: string; response: string }>();
  vi.stubGlobal("fetch", async (url: string, init: any) => {
    const u = String(url);
    if (u.includes("render-invoice-pdf")) {
      h.renderCalls.push(init?.body ? JSON.parse(init.body) : null);
      const r = h.renderReply(h.renderCalls.length);
      if (r === "throw-timeout") throw new DOMException("The signal has been aborted", "TimeoutError");
      if (r) return r;
      return new Response(JSON.stringify({ path: "inv.pdf" }));
    }
    if (u.includes("/functions/v1/send-invoices")) {
      const body = JSON.parse(init.body);
      if (h.sendInvoicesOverride) return h.sendInvoicesOverride(body);
      return h.sendInvoices(new Request("http://edge/send-invoices", { method: "POST", headers: init.headers, body: init.body }));
    }
    if (u.includes("api.stripe.com")) {
      h.stripeCalls.push(u);
      const r = h.stripeReply(u, h.stripeCalls.length);
      if (r === "throw-timeout") throw new DOMException("The signal has been aborted", "TimeoutError");
      if (r) return r;
      if (u.includes("/v1/prices")) return new Response(JSON.stringify({ id: "price_test" }));
      if (u.includes("/v1/payment_links")) return new Response(JSON.stringify({ id: "pl_test", url: "https://pay.example/link" }));
      return new Response(JSON.stringify({}));
    }
    if (u.includes("api.resend.com")) {
      const payload = JSON.parse(init.body);
      h.resendCalls.push(payload);
      const key = (init.headers?.["Idempotency-Key"] ?? null) as string | null;
      h.resendKeys.push(key);
      const n = h.resendCalls.length;
      if (h.resendIdempotency && key && idemStore.has(key)) {
        const prior = idemStore.get(key)!;
        if (prior.body === init.body) return new Response(prior.response, { status: 200 });
        return new Response(JSON.stringify({ statusCode: 409, name: "invalid_idempotent_request", message: "Same idempotency key used with a different request payload." }), { status: 409 });
      }
      const custom = h.resendReply(payload, n);
      if (custom === "throw") throw new TypeError("network connection lost");
      if (custom) return custom;
      const mode = h.resendRejects(payload, n);
      if (mode === "throw") throw new TypeError("network connection lost");
      if (mode === "badjson") return new Response("<html>ok</html>", { status: 200 });
      return mode
        ? new Response(JSON.stringify({ statusCode: 429, name: "rate_limit_exceeded", message: "Too many requests" }), { status: 429 })
        : (() => {
            const response = JSON.stringify({ id: `re_${n}` });
            h.delivered.push(payload);
            if (h.resendIdempotency && key) idemStore.set(key, { body: init.body, response });
            return new Response(response);
          })();
    }
    throw new Error("unexpected fetch " + u);
  });

  (globalThis as any).Deno = {
    env: { get: (k: string) => ({ SUPABASE_URL: "http://edge", SUPABASE_SERVICE_ROLE_KEY: SVC, RESEND_API_KEY: "re_key", INVOICE_SWEEP_CRON_TOKEN: CRON, STRIPE_SECRET_KEY_LLC_0005: "sk_test_LLC0005" } as Row)[k] },
    serve: () => {},
  };
  vi.resetModules();
  h.sendInvoices = await load(importSendInvoices);
  h.collections = await load(importCollections);
  h.callSendInvoices = post(() => h.sendInvoices);
  h.callCollections = post(() => h.collections);
  h.sweep = () => h.callSendInvoices({ cron_token: CRON });
  return h;
}
