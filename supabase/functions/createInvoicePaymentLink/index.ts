/**
 * createInvoicePaymentLink (Supabase Edge Function)
 *
 * Creates a one-off Stripe Payment Link for a single invoice's exact amount due,
 * on that invoice's LLC's connected account, and stashes the link on the invoice
 * row. The CRM stays the source of truth for the invoice document — Stripe is
 * ONLY the pay rail. This function creates and records the link; it does NOT send
 * any email and does NOT mark anything paid.
 *
 * Invoked from the React app through the strangler dispatcher
 * (src/api/base44Client.js):
 *
 *   base44.functions.invoke("createInvoicePaymentLink", { invoice_id })
 *     -> FUNCTION_ROUTES.createInvoicePaymentLink = { edge: "createInvoicePaymentLink" }
 *     -> supabase.functions.invoke("createInvoicePaymentLink", { body: { invoice_id } })
 *
 * The SAME Stripe-link logic is also INLINED in the live invoice sender (the
 * "send-invoices" edge function) which renders the "Pay Online" button — this
 * codebase deliberately avoids inter-function calls (each edge function is
 * self-contained and separately deployed). If you change the Stripe calls here,
 * mirror them into send-invoices (search "Stripe Pay Online link").
 *
 * GRACEFUL NO-OP: an LLC with no stripe_connect_account_id (14 of 15 today)
 * returns { skipped: true, reason: 'no_connect_account' } and writes nothing.
 * Only LLC-0001 (acct_…) produces a link right now.
 *
 * IDEMPOTENT: if the invoice already has a stripe_payment_url AND its recorded
 * stripe_link_amount still equals the current balance, the existing link is
 * returned unchanged — no new Stripe objects are created.
 *
 * Uses the invoice BALANCE (amount due), never total.
 *
 * NOTE ON PAYMENT STATUS: stripe_payment_status is set to 'unpaid' when a link is
 * created. It is NOT a settlement signal. ACH (us_bank_account) payments come
 * back as "processing", not settled, so this column must never be treated as
 * "paid" here — final paid status is the separate payment-received webhook lane's
 * job.
 *
 * Auth/secrets (Supabase Edge env):
 *   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY — auto-injected; service role reads
 *     the invoice + llc and writes the link fields back.
 *   STRIPE_SECRET_KEY — the platform secret key. Per-LLC connected account is
 *     selected with the "Stripe-Account" header (Stripe Connect direct charges).
 *
 * CONTRACT:
 *   Request  body : { invoice_id: uuid }
 *   Response body (HTTP 200):
 *     created : { created: true, url, payment_link_id, amount, invoice_id }
 *     reused  : { reused: true,  url, payment_link_id, amount, invoice_id }
 *     skipped : { skipped: true, reason: 'no_connect_account' | 'no_balance_due', invoice_id }
 *     error   : { error: string, invoice_id? }
 */

import { createClient } from "jsr:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// Always answer 200 + JSON so callers read the body flag instead of a generic
// non-2xx FunctionsHttpError.
function json(body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

// ─── STRIPE PAY LINK (mirror into the live send-invoices email builder) ───────
//
// Create a one-off Price + Payment Link on a connected account. Returns
// { url, id } on success or throws with a descriptive message. Pure network +
// arithmetic; performs no DB writes (the caller persists the result).
export async function createStripePaymentLink(opts: {
  stripeSecretKey: string;
  connectedAccountId: string;
  amountDue: number; // dollars
  invoiceNumber: string;
  invoiceId: string;
  llcId: string;
  residentId: string | null;
}): Promise<{ url: string; id: string }> {
  const {
    stripeSecretKey,
    connectedAccountId,
    amountDue,
    invoiceNumber,
    invoiceId,
    llcId,
    residentId,
  } = opts;

  const unitAmount = Math.round(amountDue * 100); // cents
  if (!Number.isFinite(unitAmount) || unitAmount <= 0) {
    throw new Error(`Invalid amount due for Stripe link: ${amountDue}`);
  }

  const stripeHeaders = {
    Authorization: `Bearer ${stripeSecretKey}`,
    "Content-Type": "application/x-www-form-urlencoded",
    // Direct charge on the LLC's connected account.
    "Stripe-Account": connectedAccountId,
  };

  // 1) One-off Price with an inline product. unit_amount is the exact balance.
  const priceBody = new URLSearchParams();
  priceBody.set("currency", "usd");
  priceBody.set("unit_amount", String(unitAmount));
  priceBody.set(
    "product_data[name]",
    `Invoice ${invoiceNumber || invoiceId} — Amount Due`,
  );

  const priceResp = await fetch("https://api.stripe.com/v1/prices", {
    method: "POST",
    headers: stripeHeaders,
    body: priceBody.toString(),
  });
  if (!priceResp.ok) {
    const detail = await priceResp.text().catch(() => "");
    throw new Error(`Stripe price create failed (HTTP ${priceResp.status}): ${detail.slice(0, 300)}`);
  }
  const price = await priceResp.json();
  if (!price?.id) throw new Error("Stripe price create returned no id");

  // 2) Payment Link for that price, card + ACH, with invoice metadata so the
  //    webhook lane can reconcile a payment back to this invoice later.
  const linkBody = new URLSearchParams();
  linkBody.set("line_items[0][price]", price.id);
  linkBody.set("line_items[0][quantity]", "1");
  linkBody.set("payment_method_types[0]", "card");
  linkBody.set("payment_method_types[1]", "us_bank_account");
  linkBody.set("metadata[invoice_id]", invoiceId);
  linkBody.set("metadata[invoice_number]", invoiceNumber || "");
  linkBody.set("metadata[llc_id]", llcId || "");
  linkBody.set("metadata[resident_id]", residentId || "");

  const linkResp = await fetch("https://api.stripe.com/v1/payment_links", {
    method: "POST",
    headers: stripeHeaders,
    body: linkBody.toString(),
  });
  if (!linkResp.ok) {
    const detail = await linkResp.text().catch(() => "");
    throw new Error(`Stripe payment link create failed (HTTP ${linkResp.status}): ${detail.slice(0, 300)}`);
  }
  const link = await linkResp.json();
  if (!link?.url || !link?.id) throw new Error("Stripe payment link create returned no url/id");

  return { url: link.url, id: link.id };
}
// ─── END STRIPE PAY LINK ──────────────────────────────────────────────────────

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  let invoiceId: string | undefined;
  try {
    const payload = await req.json().catch(() => ({}));
    invoiceId = payload?.invoice_id;
    if (!invoiceId) return json({ error: "invoice_id is required" });

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const stripeSecretKey = Deno.env.get("STRIPE_SECRET_KEY");
    if (!supabaseUrl || !serviceKey) {
      return json({ error: "Server misconfigured: missing Supabase service-role env.", invoice_id: invoiceId });
    }
    if (!stripeSecretKey) {
      return json({ error: "Server misconfigured: missing STRIPE_SECRET_KEY.", invoice_id: invoiceId });
    }

    const supabase = createClient(supabaseUrl, serviceKey);

    // ── Invoice ────────────────────────────────────────────────────────────────
    const { data: invoice, error: invErr } = await supabase
      .from("accounting_invoice")
      .select("*")
      .eq("id", invoiceId)
      .maybeSingle();
    if (invErr) throw invErr;
    if (!invoice) return json({ error: `Invoice not found: ${invoiceId}`, invoice_id: invoiceId });

    const balance = Number(invoice.balance ?? 0);

    // ── Idempotency: reuse the existing link while it still matches the balance ─
    if (
      invoice.stripe_payment_url &&
      invoice.stripe_link_amount != null &&
      Number(invoice.stripe_link_amount) === balance
    ) {
      return json({
        reused: true,
        url: invoice.stripe_payment_url,
        payment_link_id: invoice.stripe_payment_link_id,
        amount: balance,
        invoice_id: invoiceId,
      });
    }

    // ── No positive balance → nothing to collect, graceful no-op ────────────────
    if (!(balance > 0)) {
      return json({ skipped: true, reason: "no_balance_due", invoice_id: invoiceId });
    }

    // ── Resolve the LLC connected account. llc_id is the TEXT code (e.g.
    //    'LLC-0001') on BOTH accounting_invoice and the llc table's llc_id column
    //    (NOT its uuid id PK) — same lookup claim_invoice_number uses. ───────────
    const llcCode = invoice.llc_id;
    if (!llcCode) {
      // No LLC code on the invoice → cannot resolve a connected account. Treat as
      // a graceful no-op rather than an error (delivery proceeds without a button).
      return json({ skipped: true, reason: "no_connect_account", invoice_id: invoiceId });
    }
    const { data: llc, error: llcErr } = await supabase
      .from("llc")
      .select("stripe_connect_account_id")
      .eq("llc_id", llcCode)
      .maybeSingle();
    if (llcErr) throw llcErr;

    const connectedAccountId = llc?.stripe_connect_account_id || null;
    if (!connectedAccountId) {
      // 14 of 15 LLCs today — deliver the invoice exactly as before, no button.
      return json({ skipped: true, reason: "no_connect_account", invoice_id: invoiceId });
    }

    // ── Create the Stripe Price + Payment Link on the connected account ─────────
    const { url, id } = await createStripePaymentLink({
      stripeSecretKey,
      connectedAccountId,
      amountDue: balance,
      invoiceNumber: invoice.number || "",
      invoiceId,
      llcId: llcCode,
      residentId: invoice.resident_id || null,
    });

    // ── Persist on the invoice. Additive write of pay-rail metadata ONLY — no
    //    invoice amount/schedule/status is touched. ──────────────────────────────
    const { error: updErr } = await supabase
      .from("accounting_invoice")
      .update({
        stripe_payment_url: url,
        stripe_payment_link_id: id,
        stripe_link_amount: balance,
        stripe_payment_status: "unpaid",
      })
      .eq("id", invoiceId);
    if (updErr) throw updErr;

    return json({
      created: true,
      url,
      payment_link_id: id,
      amount: balance,
      invoice_id: invoiceId,
    });
  } catch (e) {
    console.error("[createInvoicePaymentLink] error:", e);
    return json({ error: (e as Error)?.message || String(e), invoice_id: invoiceId });
  }
});
