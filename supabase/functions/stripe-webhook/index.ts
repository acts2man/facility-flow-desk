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
 * not money the resident owes, and posting the gross would drive balances
 * negative on every surcharged payment. This handler READS that split from
 * metadata and never re-derives it — pay-portal already computed it from
 * Stripe's own card-funding data at charge time, and a second implementation
 * here could only disagree with the first.
 *
 * ── THE FEE (PR2) ────────────────────────────────────────────────────────────
 * The fee is no longer dropped. After the care payment is recorded, bookFeeRow()
 * writes it as its OWN accounting_payment row — payment_kind = the fee kind,
 * coded to expense category 550 "Bank & Merchant Fees". Per Troy's locked
 * decision it is COST RECOVERY, not new income: it offsets the Stripe cost coded
 * to that same account when the payout lands. Both card_surcharge and
 * ach_processing are treated identically.
 *
 * Three properties make that safe, and all three are load-bearing:
 *   • payment_kind keeps the fee row out of every balance / AR / statement
 *     calculation. Nothing about the invoice changes because of it.
 *   • transaction_id is SUFFIXED (`<pi>:surcharge`) so it neither collides with
 *     the care row on ux_accounting_payment_transaction_id_active nor escapes
 *     that index's dedup guarantee.
 *   • a fee-booking failure NEVER fails the request. Care beats fee: the care
 *     payment is already committed, so we record the reason on the event row and
 *     still 200. Netting the fee against the actual Stripe cost at payout time
 *     is PR3 (payout auto-reconciliation) and is NOT done here.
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
 * ── TWO PAYABLES, ONE WEBHOOK ────────────────────────────────────────────────
 * An event whose PaymentIntent carries metadata.payable_type='pni' is a payment
 * against a resident's personal-needs running account, not an invoice. It is
 * branched off FIRST, inside the try block, and returns — see
 * handlePniSettlement. That lane writes a pni_transaction deposit and a
 * pni_payment row and touches accounting_invoice / accounting_payment not at
 * all; the invoice path below it is unchanged and unreachable for those events.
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
import { sumCarePayments } from "../_shared/paymentKind.ts";
import {
  ALLOCATION_MODE_KEY,
  allocationsForRpc,
  decodeAllocation,
} from "../_shared/accountPayment.ts";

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
    // ── PNI LANE — branched FIRST, and it returns ────────────────────────────
    // A payment raised against a resident's personal-needs (PNI) running
    // account carries metadata.payable_type='pni' and has NO invoice behind it.
    // Everything below this block is the invoice path and must stay unreachable
    // for these events: resolveInvoice would find nothing, the event would be
    // marked 'invoice_not_found', and the deposit would never post.
    //
    // Nothing in the invoice path is modified by this feature. This is one
    // guarded branch with an early return, and it reads the SAME
    // metadata.care_amount_cents the invoice path reads — it never re-derives
    // the care/fee split either.
    if (String(obj?.metadata?.payable_type ?? "") === "pni") {
      return await handlePniSettlement(supabase, {
        eventId,
        eventType,
        obj,
        settlement,
        llcCode,
      });
    }

    // ── CHOSEN-ALLOCATION LANE — branched here, and it returns ───────────────
    // A payment made through the pay portal's "Choose which invoices to pay"
    // carries metadata.alloc_mode='chosen' and an allocation the PAYER decided.
    // There is nothing for the cascade to infer and nothing for the
    // single-invoice path below to guess: the invoice on the link may not even
    // be in the selection, so resolveInvoice could return an invoice that is
    // not being paid and the closed-invoice guard could skip a real settlement.
    //
    // So it branches before that, exactly like the PNI lane, and writes through
    // `record_portal_payment()` — one transaction, every invoice credited or
    // none. Nothing below is modified for it.
    //
    // Any other value, and the absent key every legacy buy.stripe.com Payment
    // Link carries, falls through to the pre-existing single-invoice path.
    if (String(obj?.metadata?.[ALLOCATION_MODE_KEY] ?? "") === "chosen") {
      return await handleChosenAllocation(supabase, { eventId, eventType, obj, settlement, llcCode });
    }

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
    // Add only what STAYED on this invoice. When the payment is larger than
    // what the invoice still owes, `cascade_payment_to_oldest()` (AFTER INSERT
    // trigger) moves the excess to the payer's older open invoices and REDUCES
    // this payment row by the amount it moved. INSERT ... RETURNING does not
    // show that reduction, so the row is read again here. Adding the full
    // settled amount would count the moved part twice (here and on the older
    // invoice), which is the overpayment double count fixed on 2026-12-16.
    // If the row cannot be read back (twice), the settled amount is NOT used:
    // the invoice is re-derived from its own care rows instead (which already
    // hold the reduced row), so a failed read can never re-create the double
    // count. Money has settled either way; nothing here returns a 500.
    let appliedHere: number | null = null;
    for (let attempt = 0; attempt < 2 && appliedHere === null && payment?.id; attempt++) {
      const { data: fresh, error: freshErr } = await supabase
        .from("accounting_payment")
        .select("amount")
        .eq("id", payment.id)
        .maybeSingle();
      if (!freshErr && fresh && fresh.amount != null && Number.isFinite(Number(fresh.amount))) {
        appliedHere = round2(Number(fresh.amount));
      }
    }
    let newAmountPaid: number | null = null;
    let newBalance: number | null = null;
    let newStatus: string | null = null;
    if (appliedHere === null) {
      // Re-derive from rows and write NOTHING else over it: syncInvoiceFromPayments
      // has already set amount_paid / balance / status (or logged why not).
      console.error(`[stripe-webhook] could not re-read payment ${payment?.id}; re-deriving invoice ${invoice.id} from its rows`);
      const synced = await syncInvoiceFromPayments(supabase, String(invoice.id));
      if (synced.ok && synced.balance != null) newBalance = round2(Number(synced.balance));
    } else {
      newAmountPaid = round2((Number(invoice.amount_paid) || 0) + appliedHere);
      const recomputed = recomputeInvoiceBalance({ ...invoice, amount_paid: newAmountPaid });
      newBalance = recomputed.balance;
      newStatus = recomputed.status;
    }
    const invoicePatch: Record<string, unknown> = { stripe_payment_status: "paid" };
    if (newAmountPaid !== null && newStatus !== null) {
      invoicePatch.amount_paid = newAmountPaid;
      invoicePatch.balance = newBalance;
      invoicePatch.status = newStatus;
    }
    const { error: invErr } = await supabase
      .from("accounting_invoice")
      .update(invoicePatch)
      .eq("id", invoice.id);
    if (invErr) throw new Error(`invoice update failed: ${invErr.message}`);

    // ── The invoices the CASCADE just credited ────────────────────────────────
    // `cascade_payment_to_oldest()` ran inside the insert above and wrote a
    // payment row against each older invoice it credited — but payment rows
    // only. Their balances are brought into line here; without it an
    // overpayment posts money to invoices that go on showing what they showed
    // before it. Best-effort and idempotent: it cannot fail this settlement.
    const cascaded = payment?.id ? await syncCascadedInvoices(supabase, String(payment.id)) : [];

    // ── Billing audit ─────────────────────────────────────────────────────────
    await supabase.from("billing_audit_log").insert({
      resident_id: invoice.resident_id ? String(invoice.resident_id) : null,
      entity_type: "Payment",
      entity_id: payment?.id ? String(payment.id) : null,
      action: "payment_posted",
      notes: `Stripe settlement: $${amount.toFixed(2)} via ${settlement.method} applied to invoice #${invoice.number || invoice.id}. PI ${settlement.paymentIntentId ?? "?"}. New balance: ${newBalance === null ? "not re-read (see logs)" : "$" + newBalance.toFixed(2)}.`
        + (hasCareSplit ? ` Fee of $${feeAmount.toFixed(2)} was collected on top and is NOT applied to this invoice.` : ""),
      performed_by: "stripe-webhook@system",
      performed_at: new Date().toISOString(),
    });

    // ── Book the FEE as its own row (PR2) ─────────────────────────────────────
    // STRICTLY AFTER the care payment is recorded and the invoice is settled.
    // See bookFeeRow's header for why that ordering is load-bearing and why a
    // failure here is a note, not a 500.
    const feeResult = await bookFeeRow(supabase, {
      invoice,
      metadata: (obj?.metadata ?? {}) as Record<string, string>,
      paymentIntentId: settlement.paymentIntentId,
      careCents: hasCareSplit ? careCentsRaw : 0,
      settledCents,
      hasCareSplit,
    });

    await markEvent(
      supabase,
      eventId,
      "processed",
      feeResult.ok ? null : `fee_booking: ${feeResult.reason}`,
      invoice.id,
    );
    return json({
      ok: true,
      invoice_id: invoice.id,
      payment_id: payment?.id,
      amount,
      fee_amount: feeAmount,
      care_split_from_metadata: hasCareSplit,
      fee_booking: feeResult,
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

// ── PNI settlement ────────────────────────────────────────────────────────────
// The whole of the PNI lane. Nothing here touches accounting_invoice,
// accounting_payment, or any function the invoice path uses.
//
// ── WHAT A SETTLEMENT DOES ───────────────────────────────────────────────────
// It inserts ONE pni_transaction row of txn_type='deposit' for the CARE amount.
// owed = purchases - deposits, so the resident's balance drops out of the
// arithmetic that was already there. There is no new balance logic — that is
// the entire design, and it is why nothing here reads or writes a total.
//
// ── THE FEE IS NOT RESIDENT MONEY ────────────────────────────────────────────
// The surcharge / processing fee is recorded on pni_payment and is NEVER
// written to pni_transaction. A fee row in that ledger would count as a
// `purchase` and make the family owe us the cost of paying us.
//
// ── IDEMPOTENCY ──────────────────────────────────────────────────────────────
// pni_payment.payment_intent_id is UNIQUE, and that column is the whole guard.
// A replayed webhook cannot double-credit because only the request that
// successfully CLAIMS the row (flips it to settled, or wins the unique index by
// inserting it) goes on to write the deposit. The duplicate path still repairs
// a missing deposit — a crash between the claim and the insert would otherwise
// strand the family's money — and cannot double-write it, because it checks for
// the deposit by the PaymentIntent id it is stamped with.
async function handlePniSettlement(
  supabase: ReturnType<typeof createClient>,
  args: {
    eventId: string;
    eventType: string;
    obj: Record<string, any>;
    settlement: ExtractedSettlement;
    llcCode: string;
  },
): Promise<Response> {
  const { eventId, eventType, obj, settlement, llcCode } = args;
  const metadata = (obj?.metadata ?? {}) as Record<string, string>;

  const paymentIntentId = settlement.paymentIntentId;
  if (!paymentIntentId) {
    await markEvent(supabase, eventId, "skipped", "pni_no_payment_intent");
    return json({ received: true, skipped: "pni_no_payment_intent", event_id: eventId });
  }

  const residentId = String(metadata?.resident_id ?? "").trim();
  if (!residentId) {
    await markEvent(supabase, eventId, "skipped", "pni_no_resident");
    return json({ received: true, skipped: "pni_no_resident", event_id: eventId });
  }
  // The LLC on the intent, falling back to the routing param. Both are the same
  // value in every case pay-portal produces. This is the LLC the pni_payment
  // row (the Stripe-side record) is stamped with.
  const pniLlc = String(metadata?.llc_id ?? "").trim() || llcCode;

  // ── THE LEDGER ROW'S LLC COMES FROM THE RESIDENT ────────────────────────────
  // pni_transaction.llc_id is stamped from resident.llc_id on EVERY insert path
  // (Add PNI dialog, check posting, and here) — never from the intent, the
  // routing param, a facility or the page. The resident is the authority: a
  // NULL llc_id escaped ReconcileDepositDialog's per-LLC scope and offered one
  // company's PNI money against another company's bank deposit, and the
  // database now refuses a live NULL outright. Read BEFORE the claim below so
  // a resident with no LLC claims nothing: we throw → 500 → Stripe retries,
  // and the retry succeeds once the resident record is fixed. Never write a
  // NULL, never fall back to another source.
  const { data: residentRow, error: residentErr } = await supabase
    .from("resident")
    .select("id, llc_id")
    .eq("id", residentId)
    .maybeSingle();
  if (residentErr) throw new Error(`resident read failed: ${residentErr.message}`);
  const residentLlc = String(residentRow?.llc_id ?? "").trim();
  if (!residentLlc) {
    throw new Error(`pni deposit refused: resident ${residentId} has no llc_id on the resident record`);
  }
  if (residentLlc !== pniLlc) {
    // Not fatal — the payment settled and the money is the resident's — but it
    // is worth a line in the logs: the link was minted for a different LLC than
    // the resident record now says.
    console.warn(`[stripe-webhook] pni llc mismatch: resident ${residentId} is ${residentLlc}, intent says ${pniLlc}; ledger row stamped ${residentLlc}`);
  }

  // ── THE SPLIT IS READ, NEVER RE-DERIVED ────────────────────────────────────
  // Exactly as the invoice path does it. pay-portal computed the fee from
  // Stripe's own card-funding data at charge time; recomputing here would be a
  // second fee implementation that can disagree with the one the family saw.
  const careCentsRaw = Number(metadata?.care_amount_cents);
  const settledCents = Math.round((settlement.amountDollars ?? 0) * 100);
  if (!Number.isInteger(careCentsRaw) || careCentsRaw <= 0 || careCentsRaw > settledCents) {
    // Refusing is the safe direction: a deposit for a made-up amount would
    // silently forgive part of a real balance.
    await markEvent(supabase, eventId, "skipped", "pni_bad_care_split");
    return json({ received: true, skipped: "pni_bad_care_split", event_id: eventId });
  }
  const feeCents = settledCents - careCentsRaw;
  const nowIso = new Date().toISOString();

  const { data: existing, error: readErr } = await supabase
    .from("pni_payment")
    .select("id, status, method_kind")
    .eq("payment_intent_id", paymentIntentId)
    .maybeSingle();
  if (readErr) throw new Error(`pni_payment read failed: ${readErr.message}`);

  // PREFER WHAT PAY-PORTAL RECORDED. It read the method type straight off the
  // ConfirmationToken at charge time and knows it exactly. Deriving it from the
  // event is the fallback, and a lossy one: our intents are created with BOTH
  // method types, so paymentMethodTypeOf() can only answer when the charge
  // object came expanded, and defaults to card otherwise.
  const methodKind =
    String(existing?.method_kind ?? "").trim() ||
    paymentMethodTypeOf(obj) ||
    (settlement.method === "ach" ? "us_bank_account" : "card");

  // ── Claim ──────────────────────────────────────────────────────────────────
  // Exactly one invocation may go on to write the deposit.
  let claimed = false;

  if (existing) {
    // Flip to settled ONLY if it is not settled already. The condition lives in
    // the UPDATE, not in the read above, so it is atomic under Postgres row
    // locking and a concurrent replay loses.
    const { data: flipped, error: flipErr } = await supabase
      .from("pni_payment")
      .update({ status: "settled", settled_at: nowIso })
      .eq("payment_intent_id", paymentIntentId)
      .neq("status", "settled")
      .select("id");
    if (flipErr) throw new Error(`pni_payment claim failed: ${flipErr.message}`);
    claimed = (flipped ?? []).length > 0;
  } else {
    // No row at all: the webhook beat pay-portal's best-effort insert, or the
    // intent was raised outside the portal. Insert it settled — the UNIQUE index
    // on payment_intent_id arbitrates the race, and 23505 means another
    // invocation already owns this settlement.
    const { error: insErr } = await supabase.from("pni_payment").insert({
      resident_id: residentId,
      llc_id: pniLlc,
      payment_intent_id: paymentIntentId,
      care_amount_cents: careCentsRaw,
      fee_cents: feeCents,
      method_kind: methodKind,
      status: "settled",
      settled_at: nowIso,
    });
    if (insErr && insErr.code !== "23505") {
      throw new Error(`pni_payment insert failed: ${insErr.message}`);
    }
    claimed = !insErr;
  }

  // ── The deposit ────────────────────────────────────────────────────────────
  // Written by the claimer. The duplicate path still checks whether the deposit
  // exists, so a crash between the claim and this insert self-heals on Stripe's
  // next retry instead of stranding the money.
  if (!claimed) {
    const { data: already } = await supabase
      .from("pni_transaction")
      .select("id")
      .eq("reference_number", paymentIntentId)
      .eq("txn_type", "deposit")
      .is("deleted_at", null)
      .limit(1)
      .maybeSingle();
    if (already) {
      await markEvent(supabase, eventId, "skipped", "pni_duplicate_payment_intent");
      return json({ received: true, skipped: "pni_duplicate_payment_intent", payment_intent_id: paymentIntentId });
    }
    // Settled row, no deposit — a previous attempt died in between. Fall through
    // and write it.
  }

  const { data: deposit, error: depErr } = await supabase
    .from("pni_transaction")
    .insert({
      resident_id: residentId,
      // From the RESIDENT record — see the block above. Never pniLlc.
      llc_id: residentLlc,
      txn_type: "deposit",
      // DOLLARS, to match every other row in this ledger. The CARE amount only.
      amount: round2(careCentsRaw / 100),
      // Pacific calendar date of settlement, per CLAUDE.md rule #3.10 — this
      // function runs in UTC and a bare toISOString() slice would post an
      // evening payment to tomorrow.
      transaction_date: todayLA(),
      description: "Online payment",
      reference_number: paymentIntentId,
      payment_method: methodKind === "us_bank_account" ? "ach" : "card",
      created_by_email: "system",
      notes: `Stripe ${methodKind === "us_bank_account" ? "ACH" : "card"} settlement (${eventType}) for PI ${paymentIntentId}.`
        + (feeCents > 0
          ? ` Charged $${(settledCents / 100).toFixed(2)} = $${(careCentsRaw / 100).toFixed(2)} to the account + $${(feeCents / 100).toFixed(2)} ${metadata?.fee_kind === "ach_processing" ? "processing fee" : "surcharge"}. The fee is recorded on pni_payment and is NOT part of this ledger.`
          : ""),
    })
    .select("id")
    .single();
  if (depErr) throw new Error(`pni deposit insert failed: ${depErr.message}`);

  await markEvent(supabase, eventId, "processed", null);
  return json({
    ok: true,
    payable_type: "pni",
    resident_id: residentId,
    pni_transaction_id: deposit?.id ?? null,
    payment_intent_id: paymentIntentId,
    care_amount_cents: careCentsRaw,
    fee_cents: feeCents,
  });
}

// ── Fee booking (PR2) ─────────────────────────────────────────────────────────
// PR1 charged care + fee as ONE PaymentIntent and posted only the care portion,
// leaving the fee collected-but-unrecorded. This books it as a SECOND
// accounting_payment row.
//
// ── WHAT THE ROW IS ──────────────────────────────────────────────────────────
// Per Troy's locked decision the fee is COST RECOVERY, not new income: a CONTRA
// to expense category 550 "Bank & Merchant Fees", the same account the Stripe
// processing cost is coded to when the payout lands. That holds for BOTH
// card_surcharge and ach_processing. This function records the fee against 550;
// it does not net it against anything — the offset happens at payout coding,
// which is PR3 (payout auto-reconciliation) and out of scope here.
//
// ── WHY IT CANNOT REDUCE THE INVOICE BALANCE ─────────────────────────────────
// The row carries the care row's invoice_id / resident_id / llc_id / facility_id
// (all true of it) but payment_kind marks it as NOT money owed. Two things keep
// it out of the balance, and both are needed:
//   1. This function never touches invoice.amount_paid / balance / status. The
//      care path above already settled the invoice and is complete without us.
//   2. edit_payment_amount — the one place that re-derives amount_paid by
//      SUMming payment rows — filters payment_kind = 'care'.
// See src/lib/paymentKind.js / _shared/paymentKind.ts for the shared predicate.
//
// ── WHY THE `:surcharge` SUFFIX ──────────────────────────────────────────────
// ux_accounting_payment_transaction_id_active is UNIQUE on transaction_id, so
// the fee row cannot reuse the bare pi_xxx — the insert would be rejected by the
// care row that already holds it. `${pi}:surcharge` sidesteps that collision AND
// gives the fee row its own dedupe key under the same index: a webhook retry
// re-derives the identical suffixed id and loses to the index, which we catch as
// "already booked". The bare pi_xxx is preserved in parent_payment_intent_id so
// the pair stays joinable without slicing the suffix off.
//
// ── WHY FAILURE HERE IS NOT AN ERROR ─────────────────────────────────────────
// Care-payment correctness outranks fee booking. The care row is already
// committed by the time we run (there is no enclosing transaction — this is the
// supabase-js REST client, so throwing would NOT roll it back, it would only
// make Stripe retry an event whose care payment is now a duplicate). A missing
// fee row is reconcilable after the fact from Stripe's own data; a lost or
// double-posted care payment is not. So every failure path returns a reason,
// gets recorded on the stripe_webhook_event row, and still 200s.
interface FeeBookingResult {
  ok: boolean;
  reason: string;
  fee_payment_id?: string;
  amount?: number;
  payment_kind?: string;
}

async function bookFeeRow(
  supabase: ReturnType<typeof createClient>,
  args: {
    invoice: Record<string, any>;
    metadata: Record<string, string>;
    paymentIntentId: string | null;
    careCents: number;
    settledCents: number;
    hasCareSplit: boolean;
  },
): Promise<FeeBookingResult> {
  const { invoice, metadata, paymentIntentId, careCents, settledCents, hasCareSplit } = args;

  try {
    // Only hosted-checkout payments carry a fee. Every legacy buy.stripe.com
    // Payment Link has no metadata at all and takes this exit.
    if (!hasCareSplit) return { ok: true, reason: "no_care_split_metadata" };
    if (!paymentIntentId) return { ok: true, reason: "no_payment_intent_id" };

    const feeKind = String(metadata?.fee_kind ?? "none").trim();
    const feeCents = Number(metadata?.fee_cents);

    if (feeKind === "none" || !Number.isInteger(feeCents) || feeCents <= 0) {
      return { ok: true, reason: "no_fee_on_this_payment" };
    }
    if (feeKind !== "card_surcharge" && feeKind !== "ach_processing") {
      // Unknown kind — the CHECK constraint would reject it anyway, and guessing
      // a GL treatment for a fee rule we don't recognise is worse than not
      // booking it. Surfaces on the event row for a human to look at.
      return { ok: false, reason: `unknown_fee_kind:${feeKind}` };
    }

    // The fee must reconcile to what actually settled: care + fee == charged.
    // If metadata disagrees with Stripe's own amount (partial capture, a
    // hand-edited PI, a pay-portal bug), booking the metadata number would put
    // an unreconciled figure into the GL. Skip and flag instead — PR3's payout
    // reconciliation is the right place to catch what that leaves behind.
    if (careCents + feeCents !== settledCents) {
      return {
        ok: false,
        reason: `fee_metadata_mismatch:care=${careCents}+fee=${feeCents}!=settled=${settledCents}`,
      };
    }

    // Resolve 550 by CODE, never by a hardcoded uuid — the id differs per
    // environment and a stale literal would code fees to whatever now owns it.
    const { data: category, error: catErr } = await supabase
      .from("expense_category")
      .select("id")
      .eq("code", "550")
      .eq("account_type", "expense")
      .limit(1)
      .maybeSingle();
    if (catErr) return { ok: false, reason: `category_lookup_failed:${catErr.message}` };
    if (!category?.id) return { ok: false, reason: "expense_category_550_not_found" };

    const amount = round2(feeCents / 100);
    const cardFunding = String(metadata?.card_funding ?? "").trim();
    const method = cardFunding === "credit"
      ? "credit_card"
      : (feeKind === "ach_processing" ? "ach" : "credit_card");
    const feeLabel = feeKind === "ach_processing" ? "ACH processing fee" : "Credit card surcharge";

    const { data: feePayment, error: feeErr } = await supabase
      .from("accounting_payment")
      .insert({
        // Same attribution as the care row — this money was collected in respect
        // of this invoice, for this resident, under this LLC.
        llc_id: invoice.llc_id,
        facility_id: invoice.facility_id,
        invoice_id: invoice.id,
        resident_id: invoice.resident_id,
        customer_id: invoice.customer_id,
        payer_alias_id: invoice.payer_alias_id,
        amount,
        payment_date: todayLA(),
        method,
        reference_number: invoice.number || null,
        status: "completed",
        // What makes this row NOT a payment on the invoice.
        payment_kind: feeKind,
        expense_category_id: category.id,
        // Suffixed so it survives the unique index the care row already occupies.
        transaction_id: `${paymentIntentId}:surcharge`,
        parent_payment_intent_id: paymentIntentId,
        posted_by_email: "stripe-webhook@system",
        notes: `${feeLabel} of $${amount.toFixed(2)} collected with PI ${paymentIntentId} `
          + `(charged $${(settledCents / 100).toFixed(2)} = $${(careCents / 100).toFixed(2)} care + $${amount.toFixed(2)} fee). `
          + `Cost recovery — coded to expense category 550 (Bank & Merchant Fees), NOT applied to invoice `
          + `#${invoice.number || invoice.id} and excluded from its balance by payment_kind.`,
      })
      .select("id")
      .single();

    // Same 23505 stance as the care row: the unique index rejecting our suffixed
    // id means a concurrent invocation (or a Stripe retry) already booked this
    // exact fee. The money IS recorded. Not an error — do not double-book.
    if (feeErr?.code === "23505") {
      return { ok: true, reason: "already_booked", amount, payment_kind: feeKind };
    }
    if (feeErr) return { ok: false, reason: `fee_insert_failed:${feeErr.message}` };

    await supabase.from("billing_audit_log").insert({
      resident_id: invoice.resident_id ? String(invoice.resident_id) : null,
      entity_type: "Payment",
      entity_id: feePayment?.id ? String(feePayment.id) : null,
      action: "fee_posted",
      notes: `${feeLabel}: $${amount.toFixed(2)} collected with PI ${paymentIntentId} and booked to `
        + `expense category 550 (Bank & Merchant Fees) as cost recovery. NOT applied to invoice `
        + `#${invoice.number || invoice.id}; the invoice balance is unchanged by this row.`,
      performed_by: "stripe-webhook@system",
      performed_at: new Date().toISOString(),
    });

    return {
      ok: true,
      reason: "booked",
      fee_payment_id: feePayment?.id,
      amount,
      payment_kind: feeKind,
    };
  } catch (e) {
    // Never let a fee problem propagate into the care path's catch — that would
    // 500 an event whose care payment already succeeded.
    const message = (e as Error)?.message || String(e);
    console.error("[stripe-webhook] fee booking error:", message);
    return { ok: false, reason: `fee_booking_exception:${message}` };
  }
}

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

/**
 * ── THE CHOSEN-ALLOCATION LANE ───────────────────────────────────────────────
 * A pay-portal payment where the PAYER picked the invoices and the amounts.
 *
 * WHY THIS IS NOT THE SINGLE-INVOICE PATH
 * That path posts one row against the invoice the link resolves to and lets
 * `cascade_payment_to_oldest()` place any surplus. Neither half is right here:
 * the payer already said where the money goes, and the link's own invoice may
 * not even be in the selection — so resolveInvoice could hand back an invoice
 * that is not being paid, and the closed-invoice guard could skip a settlement
 * that is entirely valid.
 *
 * WHY record_portal_payment AND NOT INSERTS FROM HERE
 * It is ONE transaction: every invoice credited or none. It re-validates the
 * whole selection against balances as they are at write time — a void invoice,
 * an amount above what an invoice owes, a total that does not match the charge,
 * a selection straddling two payers — and refuses the lot rather than leaving a
 * half-applied payment behind. pay-portal ran the same call with p_dry_run =>
 * true before charging; this is the same guard, at the only moment that counts.
 *
 * WHAT IT DOES NOT DO is move the invoices' balances — it writes
 * accounting_payment rows only — so syncInvoiceFromPayments follows it.
 *
 * The fee is untouched by all of this: `care_amount_cents` is the allocation's
 * sum, and bookFeeRow below still books the surcharge as its own row against
 * the LINK's invoice, coded to 550 and applied to nobody's balance.
 */
async function handleChosenAllocation(
  supabase: ReturnType<typeof createClient>,
  args: {
    eventId: string;
    eventType: string;
    obj: Record<string, any>;
    settlement: ExtractedSettlement;
    llcCode: string;
  },
): Promise<Response> {
  const { eventId, eventType, obj, settlement, llcCode } = args;
  const metadata = (obj?.metadata ?? {}) as Record<string, string>;
  const piId = settlement.paymentIntentId;

  const allocation = decodeAllocation(metadata);
  if (!piId || allocation.length === 0) {
    // The mode says "chosen" but the allocation is missing or unreadable, so
    // there is nothing to honour and guessing would credit the wrong invoice.
    // Flagged rather than silently reinterpreted as a cascade payment.
    await markEvent(supabase, eventId, "skipped", "chosen_allocation_unreadable");
    return json({ received: true, skipped: "chosen_allocation_unreadable", event_id: eventId });
  }

  // ── Idempotency ───────────────────────────────────────────────────────────
  // The event-id claim upstream stops a plain retry. This stops the narrower
  // case it cannot: a retry AFTER a prior attempt wrote the rows and then
  // failed, which upstream deliberately allows through to be reprocessed. The
  // parent row carries the PaymentIntent id (stamped below), so its presence is
  // proof the allocation is already posted. Same posture as surface 2 on the
  // single-invoice path.
  const { data: already } = await supabase
    .from("accounting_payment")
    .select("id")
    .eq("transaction_id", piId)
    .limit(1)
    .maybeSingle();
  if (already) {
    await markEvent(supabase, eventId, "skipped", "duplicate_payment_intent");
    return json({ received: true, skipped: "duplicate_payment_intent", event_id: eventId });
  }

  // ── The care/fee split, READ and never re-derived ─────────────────────────
  const careCents = Number(metadata?.care_amount_cents);
  const settledCents = Math.round((settlement.amountDollars ?? 0) * 100);
  const allocatedCents = allocation.reduce((sum, row) => sum + row.amountCents, 0);
  if (!Number.isInteger(careCents) || careCents <= 0 || careCents > settledCents) {
    await markEvent(supabase, eventId, "skipped", "chosen_allocation_no_care_split");
    return json({ received: true, skipped: "chosen_allocation_no_care_split", event_id: eventId });
  }
  // The allocation must account for the care money exactly. A mismatch means
  // the intent and its metadata disagree, and posting either figure would put
  // an unreconciled payment on somebody's invoice.
  if (allocatedCents !== careCents) {
    await markEvent(
      supabase,
      eventId,
      "error",
      `chosen_allocation_mismatch:allocated=${allocatedCents}!=care=${careCents}`,
    );
    return json({ received: true, skipped: "chosen_allocation_mismatch", event_id: eventId });
  }

  // ── The write: one transaction, every invoice or none ─────────────────────
  const { data: result, error: rpcErr } = await supabase.rpc("record_portal_payment", {
    p_allocations: allocationsForRpc(allocation),
    p_total: round2(careCents / 100),
    p_method: settlement.method === "ach" ? "ach" : "card",
    // CLAUDE.md rule 9: rows belonging to one payment event share a reference.
    p_reference: piId,
    p_payment_date: todayLA(),
    p_notes: null,
    p_dry_run: false,
  });
  if (rpcErr) {
    // A 500 here is correct: nothing was written (the RPC is all-or-nothing),
    // and Stripe retrying is exactly what we want for a transient failure.
    await markEvent(supabase, eventId, "error", `record_portal_payment:${rpcErr.message}`);
    throw new Error(`record_portal_payment failed: ${rpcErr.message}`);
  }

  const parentPaymentId = (result as any)?.parent_payment_id ?? null;
  const written = ((result as any)?.allocations ?? []) as Array<Record<string, any>>;

  // Stamp the PaymentIntent id on the parent row. This is what makes the
  // duplicate check above work on the NEXT delivery, and it puts these rows on
  // the same unique index (transaction_id) that guards the single-invoice path.
  if (parentPaymentId) {
    const { error: stampErr } = await supabase
      .from("accounting_payment")
      .update({ transaction_id: piId })
      .eq("id", parentPaymentId);
    if (stampErr) {
      console.error(`[stripe-webhook] transaction_id stamp failed for ${parentPaymentId}: ${stampErr.message}`);
    }
  }

  // ── Balances ──────────────────────────────────────────────────────────────
  // record_portal_payment writes payment rows and nothing else, so every
  // credited invoice is re-derived from its own rows here. Idempotent, and it
  // cannot fail a payment that has already settled.
  const synced: Array<{ invoice_id: string; number?: string | null; balance?: number }> = [];
  for (const row of allocation) {
    const out = await syncInvoiceFromPayments(supabase, row.invoiceId);
    if (out.ok) synced.push({ invoice_id: row.invoiceId, number: out.number, balance: out.balance });
  }

  // ── The fee, exactly as the single-invoice path books it ──────────────────
  // Attributed to the invoice the LINK was issued for, which is where the
  // charge was raised. It is coded to 550 and applied to no balance, so which
  // of the chosen invoices carries the attribution changes no resident's money.
  const linkInvoiceId = String(metadata?.invoice_id ?? "");
  const feeInvoice = linkInvoiceId
    ? await fetchInvoice(supabase, "id", linkInvoiceId)
    : null;
  const feeResult = feeInvoice
    ? await bookFeeRow(supabase, {
        invoice: feeInvoice,
        metadata,
        paymentIntentId: piId,
        careCents,
        settledCents,
        hasCareSplit: true,
      })
    : { ok: true, reason: "no_link_invoice_for_fee" };

  await supabase.from("billing_audit_log").insert({
    resident_id: feeInvoice?.resident_id ? String(feeInvoice.resident_id) : null,
    entity_type: "Payment",
    entity_id: parentPaymentId ? String(parentPaymentId) : null,
    action: "payment_posted",
    notes: `Stripe settlement (${eventType}): $${(careCents / 100).toFixed(2)} via ${settlement.method}, `
      + `applied across ${allocation.length} invoice(s) chosen by the payer. PI ${piId}. `
      + written.map((w) => `${w?.invoice_number ?? w?.invoice_id}: $${Number(w?.amount ?? 0).toFixed(2)}`).join("; ")
      + ". Same money, applied across invoices — not additional payments received."
      + (careCents !== settledCents
        ? ` Fee of $${((settledCents - careCents) / 100).toFixed(2)} was collected on top and is NOT applied to any invoice.`
        : ""),
    performed_by: "stripe-webhook@system",
    performed_at: new Date().toISOString(),
  });

  await markEvent(
    supabase,
    eventId,
    feeResult.ok ? "processed" : `processed_fee_unbooked:${feeResult.reason}`,
    null,
    linkInvoiceId || null,
  );

  return json({
    received: true,
    mode: "chosen",
    llc_id: llcCode,
    payment_intent_id: piId,
    parent_payment_id: parentPaymentId,
    invoices_credited: allocation.length,
    balances_synced: synced.length,
    fee_booked: feeResult.ok,
  });
}

/**
 * Re-derive one invoice's stored balance FROM ITS PAYMENT ROWS.
 *
 * ── WHY SUM, NOT DELTA ──────────────────────────────────────────────────────
 * The single-invoice path above bumps `amount_paid` by the amount it just
 * posted, which is correct there because it runs exactly once per PaymentIntent
 * (three idempotency surfaces guarantee it). The rows this function exists for
 * are not written by this function and cannot be counted the same way:
 *
 *   • `cascade_payment_to_oldest()` writes them inside the database, on INSERT
 *     of the parent row, and does NOT move the balances of the invoices it
 *     credits — it only writes accounting_payment rows.
 *   • `record_portal_payment()` does the same for a payer-chosen allocation.
 *
 * Deriving `amount_paid` by summing the invoice's own care rows makes this
 * idempotent and self-correcting: a webhook retry after a partial failure lands
 * on the same figure instead of double-counting, which a delta could not
 * promise. Fee rows are excluded through sumCarePayments — a surcharge is money
 * collected on top, never money the resident owes (see _shared/paymentKind.ts).
 *
 * BEST-EFFORT, ALWAYS. The money has already settled by the time this runs and
 * nothing here may fail it. Every failure is logged and swallowed; the worst
 * case is a stale balance the next payment or a reconciliation pass corrects,
 * which is strictly better than a 500 that makes Stripe retry a settled charge.
 */
async function syncInvoiceFromPayments(
  supabase: ReturnType<typeof createClient>,
  invoiceId: string,
): Promise<{ ok: boolean; number?: string | null; balance?: number }> {
  try {
    const { data: inv } = await supabase
      .from("accounting_invoice")
      .select("id, number, total, credits_applied, write_offs_applied, status")
      .eq("id", invoiceId)
      .maybeSingle();
    if (!inv) return { ok: false };
    // A terminal invoice is authoritative and is never re-derived — see
    // recomputeInvoiceBalance. Payments against one are a data problem for the
    // billing office, not something a webhook should quietly resolve.
    if (["void", "write_off"].includes(String(inv.status))) return { ok: false };

    const { data: rows } = await supabase
      .from("accounting_payment")
      .select("amount, payment_kind, is_soft_deleted")
      .eq("invoice_id", invoiceId);
    const live = (rows ?? []).filter((r: any) => !r?.is_soft_deleted);
    const amountPaid = sumCarePayments(live as any[]);

    const { balance, status } = recomputeInvoiceBalance({ ...inv, amount_paid: amountPaid });
    const { error } = await supabase
      .from("accounting_invoice")
      .update({ amount_paid: amountPaid, balance, status })
      .eq("id", invoiceId);
    if (error) {
      console.error(`[stripe-webhook] balance sync failed for invoice ${invoiceId}: ${error.message}`);
      return { ok: false };
    }
    return { ok: true, number: inv.number, balance };
  } catch (e) {
    console.error(`[stripe-webhook] balance sync threw for invoice ${invoiceId}: ${(e as Error)?.message}`);
    return { ok: false };
  }
}

/**
 * The invoices `cascade_payment_to_oldest()` just credited, brought into line.
 *
 * The cascade fires inside the database on INSERT of the payment row above and
 * writes one child row per invoice it credits — but it writes payment rows
 * ONLY. Without this, an overpayment through the pay portal would post money to
 * a payer's older invoices while those invoices went on showing their full
 * balance: the pay link would stay live, AR would overstate, and collections
 * would keep chasing a balance that had been paid.
 *
 * Best-effort and idempotent, per syncInvoiceFromPayments.
 */
async function syncCascadedInvoices(
  supabase: ReturnType<typeof createClient>,
  parentPaymentId: string,
): Promise<Array<{ invoice_id: string; number?: string | null; balance?: number }>> {
  try {
    const { data: children } = await supabase
      .from("accounting_payment")
      .select("invoice_id, is_soft_deleted")
      .eq("cascaded_from_payment_id", parentPaymentId);
    const ids = Array.from(
      new Set<string>(
        (children ?? [])
          .filter((c: any) => !c?.is_soft_deleted)
          .map((c: any) => String(c.invoice_id))
          .filter((id: string) => Boolean(id) && id !== "null"),
      ),
    );
    const out: Array<{ invoice_id: string; number?: string | null; balance?: number }> = [];
    for (const id of ids) {
      const synced = await syncInvoiceFromPayments(supabase, id);
      if (synced.ok) out.push({ invoice_id: id, number: synced.number, balance: synced.balance });
    }
    return out;
  } catch (e) {
    console.error(`[stripe-webhook] cascade sync threw for payment ${parentPaymentId}: ${(e as Error)?.message}`);
    return [];
  }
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
