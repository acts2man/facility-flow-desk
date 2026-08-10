/**
 * stripe-webhook (Supabase Edge Function) — SETTLEMENT lane, step 2/3
 *
 * ONE shared endpoint for every LLC's standalone Stripe account. It verifies the
 * inbound signature against the correct LLC's OWN webhook secret, records a
 * payment when money actually SETTLES, recomputes the invoice balance with the
 * locked formula, flips the invoice to `paid` at zero balance, and is idempotent
 * against Stripe's retries. It does NOT create Stripe objects and does NOT send
 * email — it only reconciles settled money back onto the CRM invoice.
 *
 * STANDALONE per-LLC model (see _shared/resolveStripeKey.ts): each LLC has its
 * own Stripe account, its own API key, AND its own webhook signing secret. There
 * is NO Stripe Connect and NO global platform key.
 *
 * ── LLC ROUTING ──────────────────────────────────────────────────────────────
 * The endpoint is registered per-LLC with a `?llc=LLC-0013` query param. That
 * param only SELECTS which whsec_ to verify against — it is untrusted. The raw
 * body must still cryptographically verify under the resolved secret; a forged
 * param proves nothing and is rejected (400).
 *
 * ── WHAT WE ACT ON (ACH-safe) ────────────────────────────────────────────────
 * EXACTLY ONE event type creates a payment:
 *   • payment_intent.succeeded   (card + settled ACH)
 *
 * `charge.succeeded` is DELIBERATELY IGNORED (it falls through to the
 * unhandled_type 200 no-op). It used to be handled as a belt-and-suspenders
 * second lane, but one card payment fires BOTH events ~50ms apart as two
 * DISTINCT event ids — so the event-id claim table below cannot dedupe them, and
 * the two invocations raced each other's read-then-write duplicate check and
 * double-posted. That is not hypothetical: the $1.00 LLC-0013 card test on
 * 2026-07-22 wrote two payment rows 3ms apart for PI
 * pi_3Tw4XxBlX6g81zOf1RyeOb4r. Acting on the PaymentIntent alone removes the
 * race at the source, and makes the handler's behaviour identical whether a
 * given standalone account is subscribed to one event type or both.
 *
 * We also deliberately do NOT act on checkout.session.completed: for ACH
 * (us_bank_account) the money is only "processing" at that point, not settled. A
 * bounced/failed ACH therefore never produces a payment.
 *
 * ── AMOUNT ───────────────────────────────────────────────────────────────────
 * The ACTUAL settled amount from Stripe (cents → dollars, round2), run through
 * the SAME recomputeInvoiceBalance the frontend uses. Overpay leaves a negative
 * balance (credit); underpay leaves the invoice open.
 *
 * ONE EXCEPTION, added with the hosted checkout page (PR1): when the
 * PaymentIntent carries metadata.care_amount_cents, the settled amount is
 * care + fee, and only the CARE portion is posted to the invoice. The fee is
 * revenue for accepting the card, not money the resident owes, and posting the
 * gross would drive balances negative on every surcharged payment. This handler
 * READS that split from metadata and never re-derives it — pay-portal already
 * computed it from Stripe's own card-funding data at charge time, and a second
 * implementation here could only disagree with the first. Splitting the fee out
 * to its own GL account (550) is PR2.
 *
 * ── IDEMPOTENCY (three surfaces) ─────────────────────────────────────────────
 *   1. stripe_webhook_event.event_id (PK): a Stripe event is claimed once. A
 *      retry of an already-PROCESSED event is a 200 no-op.
 *   2. accounting_payment.transaction_id = payment_intent id: an advisory
 *      read-then-write check. It catches the ordinary sequential case cheaply,
 *      but it is NOT a guarantee — two concurrent invocations can both read
 *      "no payment" and both proceed to insert.
 *   3. THE GUARANTEE — the partial unique index
 *      ux_accounting_payment_transaction_id_active on
 *      accounting_payment(transaction_id) WHERE transaction_id IS NOT NULL AND
 *      COALESCE(is_soft_deleted,false) = false (see
 *      supabase/migrations/20260807000300_accounting_payment_transaction_id_unique.sql).
 *      The loser of any race gets Postgres error 23505, which this function
 *      catches and treats as "already recorded" → 200, not 500. Dedup therefore
 *      holds at the storage layer even if surface 2 is raced past.
 *
 * ── GUARDS ───────────────────────────────────────────────────────────────────
 * Never touch a void / write_off / already-paid invoice.
 *
 * ── HTTP CONTRACT ────────────────────────────────────────────────────────────
 *   400 : signature or routing failure ONLY (bad/malformed/unverifiable request).
 *   500 : unexpected server error — Stripe SHOULD retry (transient DB failure,
 *         Stripe API failure during mapping). The event row is left non-processed
 *         so the retry reprocesses.
 *   200 : every settled business outcome — handled, ignored type, invoice not
 *         found, invoice closed, duplicate. These are NOT retryable, so we 200 to
 *         stop Stripe's infinite retry.
 *
 * Env (Supabase Edge):
 *   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY — auto-injected; service role reads
 *     the invoice and writes payment / invoice / event / audit rows.
 *   STRIPE_WEBHOOK_SECRET_<LLC_CODE> — the LLC's own endpoint signing secret,
 *     resolved from the `?llc=` param via _shared/resolveStripeWebhookSecret.ts.
 *   STRIPE_SECRET_KEY_<LLC_CODE> — the LLC's API key, used ONLY for the optional
 *     checkout-session lookup fallback when mapping an event to an invoice.
 *
 * DEPLOY NOTE: must be deployed with verify_jwt = false (Stripe calls it
 * unauthenticated). Not deployed by this PR.
 */

import { createClient } from "jsr:@supabase/supabase-js@2";
import { resolveStripeWebhookSecret } from "../_shared/resolveStripeWebhookSecret.ts";
import { resolveStripeKey } from "../_shared/resolveStripeKey.ts";
import { recomputeInvoiceBalance } from "../_shared/recomputeInvoiceBalance.ts";

// Stripe's default signature freshness tolerance (seconds). Retries are re-signed
// with a fresh timestamp, so this never rejects legitimate retries.
const SIGNATURE_TOLERANCE_SECONDS = 300;

// EXACTLY ONE settlement event type. Adding `charge.succeeded` back here
// re-opens the double-post race documented in the header — one card payment
// fires both, as two distinct event ids, ~50ms apart. Don't.
const SETTLEMENT_EVENT_TYPES = new Set([
  "payment_intent.succeeded",
]);

function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

// Today's calendar date in America/Los_Angeles as 'YYYY-MM-DD'. Deno's
// `new Date()` runs in UTC, so `new Date().toISOString().slice(0,10)` records
// payments against "tomorrow" between ~4pm PT and midnight. This mirrors
// todayLA() in src/lib/dateLA.js and todayPT() in
// supabase/functions/triggerCatchUpOnProfileCreate/index.ts. See CLAUDE.md
// timezone rule.
const todayLA = (): string =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

// ── Signature verification ───────────────────────────────────────────────────
// Verify the `Stripe-Signature` header the way Stripe's own libraries do:
//   header = "t=<ts>,v1=<hex>,v1=<hex>,..."
//   signed_payload = `${t}.${rawBody}`
//   expected = HMAC_SHA256(secret, signed_payload) as lowercase hex
// A match against ANY provided v1 (constant-time) with a fresh timestamp passes.
async function verifyStripeSignature(
  rawBody: string,
  sigHeader: string | null,
  secret: string,
  nowSeconds: number,
): Promise<boolean> {
  if (!sigHeader) return false;

  let timestamp = "";
  const v1Signatures: string[] = [];
  for (const part of sigHeader.split(",")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key === "t") timestamp = value;
    else if (key === "v1") v1Signatures.push(value);
  }
  if (!timestamp || v1Signatures.length === 0) return false;

  // Replay protection — reject signatures outside the tolerance window.
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowSeconds - ts) > SIGNATURE_TOLERANCE_SECONDS) {
    return false;
  }

  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBytes = await crypto.subtle.sign("HMAC", key, enc.encode(`${timestamp}.${rawBody}`));
  const expected = [...new Uint8Array(sigBytes)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  return v1Signatures.some((candidate) => timingSafeEqualHex(candidate, expected));
}

// Constant-time hex-string comparison (no early return on first mismatch).
function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ── Event object extraction ──────────────────────────────────────────────────
// Pull the fields we need out of either a payment_intent or a charge object.
interface ExtractedSettlement {
  paymentIntentId: string | null;
  amountDollars: number | null;
  method: "credit_card" | "ach";
  metadataInvoiceId: string | null;
  paymentLinkId: string | null;
}

// The charge.succeeded branch that used to live here is GONE along with the
// event itself — see SETTLEMENT_EVENT_TYPES. This now reads a PaymentIntent and
// nothing else.
function extractSettlement(obj: Record<string, any>): ExtractedSettlement {
  const metadata = (obj?.metadata ?? {}) as Record<string, string>;
  const metadataInvoiceId = metadata?.invoice_id || null;
  // payment_link may appear on a session-shaped object; the PI usually lacks it
  // (handled by the API fallback in resolveInvoice).
  const paymentLinkId = typeof obj?.payment_link === "string" ? obj.payment_link : null;

  // amount_received is the net settled amount on the PI.
  const cents = Number(obj?.amount_received ?? obj?.amount ?? NaN);

  return {
    paymentIntentId: typeof obj?.id === "string" ? obj.id : null,
    amountDollars: Number.isFinite(cents) ? round2(cents / 100) : null,
    method: paymentMethodTypeOf(obj) === "us_bank_account" ? "ach" : "credit_card",
    metadataInvoiceId,
    paymentLinkId,
  };
}

// Which payment method actually settled, read off the PaymentIntent alone.
//
// The charge object carries the authoritative `payment_method_details.type`, and
// how it hangs off the PI depends on the account's pinned API version: older
// versions expand `charges.data[]`, newer ones expose `latest_charge` (a bare id
// string unless expanded). We try both, then fall back.
//
// The FALLBACK IS NARROW ON PURPOSE. `payment_method_types` is the list of
// methods the PI was CREATED with, not the one used — our links are created with
// ["card","us_bank_account"], so a plain `.includes("us_bank_account")` would
// stamp every card settlement as ACH. It is only trustworthy when it holds
// exactly one entry. Anything else falls through to credit_card, which is also
// the safer default: `method` feeds the payment row and the audit note, and ACH
// is the value that carries "this can still bounce" connotations downstream.
function paymentMethodTypeOf(obj: Record<string, any>): string | null {
  const fromCharges = obj?.charges?.data?.[0]?.payment_method_details?.type;
  if (typeof fromCharges === "string") return fromCharges;

  // latest_charge is a string id when unexpanded — only an object is useful here.
  const latest = obj?.latest_charge;
  const fromLatest = (latest && typeof latest === "object")
    ? latest?.payment_method_details?.type
    : null;
  if (typeof fromLatest === "string") return fromLatest;

  const types = obj?.payment_method_types;
  if (Array.isArray(types) && types.length === 1 && typeof types[0] === "string") {
    return types[0];
  }
  return null;
}

Deno.serve(async (req) => {
  const nowSeconds = Math.floor(Date.now() / 1000);

  // ── Routing: which LLC's secret verifies this request? ──────────────────────
  const url = new URL(req.url);
  const llcCode = url.searchParams.get("llc") || "";
  const whsec = resolveStripeWebhookSecret(llcCode);
  if (!whsec) {
    // Bad/missing/malformed llc param, or no secret configured → routing failure.
    return json({ error: "unknown_or_unconfigured_llc" }, 400);
  }

  // Raw body is REQUIRED for signature verification — never req.json() first.
  const rawBody = await req.text();
  const verified = await verifyStripeSignature(
    rawBody,
    req.headers.get("stripe-signature"),
    whsec,
    nowSeconds,
  );
  if (!verified) {
    return json({ error: "invalid_signature" }, 400);
  }

  // Signature is valid → the payload is trustworthy Stripe data.
  let event: Record<string, any>;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  const eventId: string | undefined = event?.id;
  const eventType: string = event?.type ?? "";
  if (!eventId) return json({ error: "missing_event_id" }, 400);

  // Ignore everything that isn't a settlement — 200 so Stripe stops retrying.
  if (!SETTLEMENT_EVENT_TYPES.has(eventType)) {
    return json({ received: true, skipped: "unhandled_type", type: eventType });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceKey) {
    // Server misconfig — let Stripe retry.
    return json({ error: "server_misconfigured" }, 500);
  }
  const supabase = createClient(supabaseUrl, serviceKey);

  const obj = (event?.data?.object ?? {}) as Record<string, any>;
  const settlement = extractSettlement(obj);

  // ── Idempotency surface 1: claim the event id ───────────────────────────────
  const { error: claimErr } = await supabase.from("stripe_webhook_event").insert({
    event_id: eventId,
    payment_intent_id: settlement.paymentIntentId,
    llc_id: llcCode,
    type: eventType,
    status: "received",
    received_at: new Date().toISOString(),
  });
  if (claimErr) {
    if (claimErr.code === "23505") {
      // Event already claimed. If it PROCESSED, this is a genuine duplicate → no-op.
      // If it errored/received (a prior transient failure), allow reprocessing.
      const { data: existing } = await supabase
        .from("stripe_webhook_event")
        .select("status")
        .eq("event_id", eventId)
        .maybeSingle();
      if (existing?.status === "processed") {
        return json({ received: true, skipped: "duplicate_event", event_id: eventId });
      }
      // fall through and reprocess (row already exists)
    } else {
      return json({ error: "event_claim_failed", detail: claimErr.message }, 500);
    }
  }

  try {
    // ── Map the settlement back to an invoice ────────────────────────────────
    const invoice = await resolveInvoice(supabase, settlement, llcCode);
    if (!invoice) {
      await markEvent(supabase, eventId, "skipped", "invoice_not_found");
      return json({ received: true, skipped: "invoice_not_found", event_id: eventId });
    }

    // ── Guard: never modify a closed invoice ─────────────────────────────────
    if (["void", "write_off", "paid"].includes(invoice.status)) {
      await markEvent(supabase, eventId, "skipped", `invoice_${invoice.status}`, invoice.id);
      return json({ received: true, skipped: `invoice_${invoice.status}`, invoice_id: invoice.id });
    }

    // ── Idempotency surface 2: one payment per payment_intent ─────────────────
    // Advisory only — the unique index (surface 3) is what guarantees it. This
    // read just avoids doing the work when the answer is already obvious.
    if (settlement.paymentIntentId) {
      const { data: dupePayment } = await supabase
        .from("accounting_payment")
        .select("id")
        .eq("transaction_id", settlement.paymentIntentId)
        .limit(1)
        .maybeSingle();
      if (dupePayment) {
        await markEvent(supabase, eventId, "skipped", "duplicate_payment_intent", invoice.id);
        return json({ received: true, skipped: "duplicate_payment_intent", invoice_id: invoice.id });
      }
    }

    // ── CARE vs FEE (hosted checkout, PR1) ────────────────────────────────────
    // A payment made through the custom checkout page (/pay/<token>) settles for
    // care + fee, and the fee is OUR revenue for accepting the card — it is not
    // money the resident owes and must never reduce their invoice balance. The
    // split is carried in the PaymentIntent's metadata by pay-portal, which
    // computed it from Stripe's own card-funding data at charge time.
    //
    // THIS HANDLER DOES NOT RE-DERIVE THE SPLIT. It reads care_amount_cents and
    // posts THAT as the payment amount. Recomputing here would mean two
    // independent fee implementations that can disagree, and the one that
    // decides what a family was charged already ran.
    //
    // No metadata (every legacy buy.stripe.com Payment Link, i.e. all 114 live
    // ones) → settled amount, exactly as before. The full fee-to-550 posting is
    // PR2; PR1 only needs the balance to stay honest during the pilot.
    const careCentsRaw = Number(obj?.metadata?.care_amount_cents);
    const settledCents = Math.round((settlement.amountDollars ?? 0) * 100);
    const hasCareSplit =
      Number.isInteger(careCentsRaw) && careCentsRaw > 0 && careCentsRaw <= settledCents;
    const amount = hasCareSplit ? round2(careCentsRaw / 100) : settlement.amountDollars;
    const feeAmount = hasCareSplit ? round2((settledCents - careCentsRaw) / 100) : 0;

    if (!(amount && amount > 0)) {
      await markEvent(supabase, eventId, "skipped", "no_settled_amount", invoice.id);
      return json({ received: true, skipped: "no_settled_amount", invoice_id: invoice.id });
    }

    // ── Record ONE payment (mirrors MobilePostPayment / applyPaymentsToInvoice) ─
    const { data: payment, error: payErr } = await supabase
      .from("accounting_payment")
      .insert({
        llc_id: invoice.llc_id,
        facility_id: invoice.facility_id,
        invoice_id: invoice.id,
        resident_id: invoice.resident_id,
        customer_id: invoice.customer_id,
        payer_alias_id: invoice.payer_alias_id,
        amount,
        payment_date: todayLA(),
        method: settlement.method,
        reference_number: invoice.number || null,
        status: "completed",
        transaction_id: settlement.paymentIntentId,
        posted_by_email: "stripe-webhook@system",
        notes: `Stripe ${settlement.method === "ach" ? "ACH" : "card"} settlement (${eventType}) for PI ${settlement.paymentIntentId ?? "?"}.`
          + (hasCareSplit
            ? ` Hosted checkout: charged $${(settledCents / 100).toFixed(2)} = $${amount.toFixed(2)} care + $${feeAmount.toFixed(2)} ${obj?.metadata?.fee_kind === "ach_processing" ? "processing fee" : "surcharge"}. Only the care portion is posted here; the fee is handled separately.`
            : ""),
      })
      .select("id")
      .single();

    // ── Idempotency surface 3: the DB had the last word ───────────────────────
    // 23505 = unique_violation on ux_accounting_payment_transaction_id_active,
    // i.e. a concurrent invocation inserted the payment for this PI between our
    // duplicate read above and this insert. The money IS recorded — by the
    // winner — so this is a successful no-op, NOT an error. Returning 200 (never
    // 500) matters: a 500 makes Stripe retry an event that can only ever lose
    // the same race again.
    if (payErr?.code === "23505") {
      await markEvent(supabase, eventId, "skipped", "duplicate_payment_intent", invoice.id);
      return json({
        received: true,
        skipped: "duplicate_payment_intent",
        detail: "unique index rejected a concurrent duplicate insert",
        invoice_id: invoice.id,
      });
    }
    if (payErr) throw new Error(`payment insert failed: ${payErr.message}`);

    // ── Bump amount_paid and recompute the balance canonically ────────────────
    const newAmountPaid = round2((Number(invoice.amount_paid) || 0) + amount);
    const { balance: newBalance, status: newStatus } = recomputeInvoiceBalance({
      ...invoice,
      amount_paid: newAmountPaid,
    });
    const { error: invErr } = await supabase
      .from("accounting_invoice")
      .update({
        amount_paid: newAmountPaid,
        balance: newBalance,
        status: newStatus,
        stripe_payment_status: "paid",
      })
      .eq("id", invoice.id);
    if (invErr) throw new Error(`invoice update failed: ${invErr.message}`);

    // ── Billing audit ─────────────────────────────────────────────────────────
    await supabase.from("billing_audit_log").insert({
      resident_id: invoice.resident_id ? String(invoice.resident_id) : null,
      entity_type: "Payment",
      entity_id: payment?.id ? String(payment.id) : null,
      action: "payment_posted",
      notes: `Stripe settlement: $${amount.toFixed(2)} via ${settlement.method} applied to invoice #${invoice.number || invoice.id}. PI ${settlement.paymentIntentId ?? "?"}. New balance: $${newBalance.toFixed(2)}.`
        + (hasCareSplit ? ` Fee of $${feeAmount.toFixed(2)} was collected on top and is NOT applied to this invoice.` : ""),
      performed_by: "stripe-webhook@system",
      performed_at: new Date().toISOString(),
    });

    await markEvent(supabase, eventId, "processed", null, invoice.id);
    return json({
      ok: true,
      invoice_id: invoice.id,
      payment_id: payment?.id,
      amount,
      fee_amount: feeAmount,
      care_split_from_metadata: hasCareSplit,
      new_balance: newBalance,
      new_status: newStatus,
    });
  } catch (e) {
    // Unexpected/transient — leave the event non-processed and let Stripe retry.
    const message = (e as Error)?.message || String(e);
    console.error("[stripe-webhook] processing error:", message);
    await markEvent(supabase, eventId, "error", message).catch(() => {});
    return json({ error: "processing_error", detail: message }, 500);
  }
});

// ── Invoice mapping ────────────────────────────────────────────────────────────
// Order: (1) metadata.invoice_id on the event object, (2) payment_link id on the
// object → accounting_invoice.stripe_payment_link_id, (3) Stripe API fallback:
// look up the checkout session for this payment_intent and read its
// metadata.invoice_id / payment_link. The fallback exists because link-level
// metadata and the payment_link id live on the Checkout Session, and are not
// guaranteed on the payment_intent / charge object itself.
async function resolveInvoice(
  supabase: ReturnType<typeof createClient>,
  settlement: ExtractedSettlement,
  llcCode: string,
): Promise<Record<string, any> | null> {
  // (1) direct metadata
  if (settlement.metadataInvoiceId) {
    const inv = await fetchInvoice(supabase, "id", settlement.metadataInvoiceId);
    if (inv) return inv;
  }
  // (2) payment_link on the object
  if (settlement.paymentLinkId) {
    const inv = await fetchInvoice(supabase, "stripe_payment_link_id", settlement.paymentLinkId);
    if (inv) return inv;
  }
  // (3) Stripe API fallback — resolve the checkout session for this PI.
  if (settlement.paymentIntentId) {
    const stripeKey = resolveStripeKey(llcCode);
    if (stripeKey) {
      const resp = await fetch(
        `https://api.stripe.com/v1/checkout/sessions?payment_intent=${encodeURIComponent(settlement.paymentIntentId)}&limit=1`,
        { headers: { Authorization: `Bearer ${stripeKey}` } },
      );
      if (!resp.ok) {
        throw new Error(`Stripe session lookup failed (HTTP ${resp.status})`);
      }
      const sessions = await resp.json();
      const session = sessions?.data?.[0] ?? null;
      const sessionInvoiceId = session?.metadata?.invoice_id || null;
      const sessionLinkId = typeof session?.payment_link === "string" ? session.payment_link : null;
      if (sessionInvoiceId) {
        const inv = await fetchInvoice(supabase, "id", sessionInvoiceId);
        if (inv) return inv;
      }
      if (sessionLinkId) {
        const inv = await fetchInvoice(supabase, "stripe_payment_link_id", sessionLinkId);
        if (inv) return inv;
      }
    }
  }
  return null;
}

async function fetchInvoice(
  supabase: ReturnType<typeof createClient>,
  column: "id" | "stripe_payment_link_id",
  value: string,
): Promise<Record<string, any> | null> {
  const { data, error } = await supabase
    .from("accounting_invoice")
    .select("*")
    .eq(column, value)
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`invoice lookup by ${column} failed: ${error.message}`);
  return data ?? null;
}

async function markEvent(
  supabase: ReturnType<typeof createClient>,
  eventId: string,
  status: string,
  error: string | null = null,
  invoiceId: string | null = null,
): Promise<void> {
  const patch: Record<string, unknown> = { status, error };
  if (status === "processed" || status === "skipped" || status === "error") {
    patch.processed_at = new Date().toISOString();
  }
  if (invoiceId) patch.invoice_id = invoiceId;
  await supabase.from("stripe_webhook_event").update(patch).eq("event_id", eventId);
}
