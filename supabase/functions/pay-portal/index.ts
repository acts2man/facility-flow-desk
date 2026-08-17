// ============================================================================
// pay-portal — anonymous (verify_jwt = false), service-role edge function that
// backs the family-facing hosted checkout page at
// https://sacseniorcarecrm.com/pay/<token>.
//
// Modeled on timesheet-portal: families have NO CRM login, so the ONLY identity
// is the link token. Every action resolves `token -> invoice_pay_link ->
// accounting_invoice` and operates strictly on that one invoice.
//
// ── THE TWO RULES THAT MATTER MOST ──────────────────────────────────────────
//
// 1. THE CLIENT NEVER NAMES AN INVOICE. There is no invoice_id parameter on any
//    action, and adding one would turn a bearer token into an enumeration
//    surface over every invoice in the database. Token in; invoice, LLC, payer,
//    amount owed and Stripe key all derived server-side.
//
// 2. THE CLIENT NEVER NAMES A FEE — OR A CARD TYPE. The browser hands over a
//    ConfirmationToken id and nothing else. This function retrieves that token
//    FROM STRIPE and reads payment_method_preview.type and
//    payment_method_preview.card.funding off Stripe's own response, then
//    computes the fee from those (see ../_shared/paymentFees.ts). A browser
//    claiming "this is a debit card" or "the fee is $0" changes nothing, and
//    `prepare` (what we display) and `pay` (what we charge) both re-read from
//    Stripe rather than trusting the earlier round trip.
//
// ── ACTIONS ─────────────────────────────────────────────────────────────────
//   quote    { token }
//              -> what to show the family before they type anything.
//   prepare  { token, confirmation_token_id, amount_to_pay_cents? }
//              -> the fee for THIS method and THIS amount. Charges nothing.
//   pay      { token, confirmation_token_id, amount_to_pay_cents }
//              -> recompute the fee from scratch, create/find the Stripe
//                 Customer, create + confirm the PaymentIntent.
//   receipt  { token, payment_intent_id }
//              -> PDF receipt with the surcharge on its OWN line.
//
// ── WHAT THIS FUNCTION DOES *NOT* DO ────────────────────────────────────────
// It records NO payment. accounting_payment rows are written by stripe-webhook
// when money actually settles — an ACH debit is only "processing" here, and a
// payment written at confirm time would post money that can still bounce. The
// split between the care amount and the fee travels to that webhook in the
// PaymentIntent's metadata; the webhook reads it and does NOT re-derive it.
//
// ── TOKEN LIFETIME ──────────────────────────────────────────────────────────
// No expiry timestamp. The token is alive exactly while the invoice still owes
// money: every action re-reads the LIVE invoice and refuses once balance <= 0 or
// status is paid / void / write_off. Revoking a link (status = 'revoked') kills
// it immediately regardless of balance.
//
// ── PILOT GATE ──────────────────────────────────────────────────────────────
// llc.hosted_checkout_enabled is checked on EVERY action, not just at mint time.
// Switching the flag off is therefore a kill switch for links already in
// families' inboxes, and the 114 live buy.stripe.com Payment Links are entirely
// unaffected either way.
//
// REQUIRED SECRETS
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY        — auto-injected
//   STRIPE_SECRET_KEY_<LLC>                        — per-LLC (resolveStripeKey)
//   STRIPE_PUBLISHABLE_KEY_<LLC>                   — per-LLC, NEW in this PR
//   PAY_PORTAL_BASE_URL                            — optional; default below
//
// DEPLOY NOTE: must be deployed with verify_jwt = false (families are
// anonymous). Not deployed by this PR.
// ============================================================================

import { createClient } from "jsr:@supabase/supabase-js@2";
import { resolveStripeKey } from "../_shared/resolveStripeKey.ts";
import { resolveStripePublishableKey } from "../_shared/resolveStripePublishableKey.ts";
import { computeFee, FEE_POLICY_TEXT, FEE_LABELS } from "../_shared/paymentFees.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });

/** Where the family-facing page lives. Used for the 3DS/redirect return_url. */
const PORTAL_BASE = (Deno.env.get("PAY_PORTAL_BASE_URL") ?? "https://sacseniorcarecrm.com").replace(/\/+$/, "");

/** Smallest payment we will take. Partial payments are allowed from $1 up. */
const MIN_PAYMENT_CENTS = 100;

/** Only these two methods are offered. Anything else is refused before charging. */
const SUPPORTED_METHOD_TYPES = new Set(["card", "us_bank_account"]);

/**
 * A `pay` claim older than this is assumed to belong to a crashed request and is
 * reclaimable, so a dropped connection can never permanently brick a link.
 */
const IN_FLIGHT_STALE_MS = 2 * 60 * 1000;

/** Tokens are 40 lowercase hex chars (see send-invoices' mintToken). */
const isToken = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{40}$/.test(s);

/** Stripe object ids are safe id characters only — never interpolate raw input into a URL. */
const isStripeId = (s: unknown): s is string =>
  typeof s === "string" && s.length > 0 && s.length <= 255 && /^[A-Za-z0-9_]+$/.test(s);

const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/** CLAUDE.md rule #8 — the "#NN " prefix is a UI-only label, never external-facing. */
const cleanFacilityName = (name: unknown): string =>
  String(name ?? "").replace(/^#\d+\s*/, "").trim();

/**
 * A resident is identified to the payer by FIRST INITIAL + LAST NAME and nothing
 * else. The family already knows who they are paying for; a pay page reachable
 * by anyone holding a URL must not confirm a full name, and must never carry a
 * DOB, a diagnosis, a room, or a placement detail.
 */
const residentLabel = (first: unknown, last: unknown): string => {
  const f = String(first ?? "").trim();
  const l = String(last ?? "").trim();
  const initial = f ? `${f[0].toUpperCase()}. ` : "";
  return `${initial}${l}`.trim() || "Resident";
};

const centsOf = (numeric: unknown): number => Math.round(Number(numeric ?? 0) * 100);

// ── Stripe REST helpers ──────────────────────────────────────────────────────
// No SDK: every other Stripe call in this codebase is raw fetch + urlencoded
// (createInvoicePaymentLink, send-invoices, stripe-webhook), and matching that
// keeps the cold start small.

interface StripeResult<T> { ok: boolean; status: number; body: T }

async function stripeGet<T = Record<string, any>>(key: string, path: string): Promise<StripeResult<T>> {
  const r = await fetch(`https://api.stripe.com/v1/${path}`, {
    headers: { Authorization: `Bearer ${key}` },
  });
  return { ok: r.ok, status: r.status, body: await r.json().catch(() => ({})) as T };
}

async function stripePost<T = Record<string, any>>(
  key: string,
  path: string,
  form: URLSearchParams,
  idempotencyKey?: string,
): Promise<StripeResult<T>> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/x-www-form-urlencoded",
  };
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  const r = await fetch(`https://api.stripe.com/v1/${path}`, { method: "POST", headers, body: form.toString() });
  return { ok: r.ok, status: r.status, body: await r.json().catch(() => ({})) as T };
}

// ── Token → everything ───────────────────────────────────────────────────────
// The single resolution path. Every action calls this first and NOTHING in an
// action may bypass it: this is where the link, the pilot flag, the invoice's
// open-ness and the LLC's Stripe keys are all proven at once, against live rows,
// on every request.

interface PayContext {
  link: Record<string, any>;
  invoice: Record<string, any>;
  llcCode: string;
  stripeKey: string;
  publishableKey: string;
  facilityName: string;
  /**
   * Who the family is actually paying — the BILLING LLC, resolved from the
   * invoice's llc_id. Trading name first, entity name otherwise. No "#NN"
   * stripping here: that rule is for facility names, not LLC names.
   */
  billerName: string;
  residentName: string;
  balanceCents: number;
}

type Ctx = { ok: true; ctx: PayContext } | { ok: false; response: Response };

async function loadContext(
  supabase: ReturnType<typeof createClient>,
  token: unknown,
): Promise<Ctx> {
  const fail = (error: string, message: string, status = 404) =>
    ({ ok: false as const, response: json({ ok: false, error, message }, status) });

  // A malformed token is refused without touching the database — a bad token is
  // indistinguishable from a nonexistent one either way, and this keeps random
  // probing off the query path entirely.
  if (!isToken(token)) return fail("invalid_link", "This payment link isn't valid. Please use the link in your invoice email.");

  const { data: link, error: linkErr } = await supabase
    .from("invoice_pay_link")
    .select("id, token, invoice_id, llc_id, status, stripe_customer_id, pay_in_flight_at, used_at")
    .eq("token", token)
    .maybeSingle();
  if (linkErr) return fail("lookup_failed", "We couldn't open this payment link. Please try again.", 500);
  if (!link) return fail("invalid_link", "This payment link isn't valid. Please use the link in your invoice email.");
  if (link.status === "revoked") {
    return fail("link_revoked", "This payment link has been cancelled. Please contact the billing office.", 410);
  }

  const { data: invoice, error: invErr } = await supabase
    .from("accounting_invoice")
    .select("id, number, status, balance, total, llc_id, facility_id, resident_id, billing_profile_id, payer_alias_id, delivery_email, due_date")
    .eq("id", link.invoice_id)
    .maybeSingle();
  if (invErr) return fail("lookup_failed", "We couldn't open this invoice. Please try again.", 500);
  if (!invoice) return fail("invalid_link", "This payment link isn't valid. Please contact the billing office.");

  // llc_id is re-derived from the INVOICE, never taken from the link row: if an
  // invoice were ever re-attributed to another LLC, the stale copy on the link
  // would otherwise send the payment to the wrong Stripe account.
  const llcCode = String(invoice.llc_id ?? "");
  const { data: llc } = await supabase
    .from("llc")
    .select("llc_id, name, dba_name, hosted_checkout_enabled")
    .eq("llc_id", llcCode)
    .maybeSingle();
  if (!llc?.hosted_checkout_enabled) {
    // Kill switch: flipping the flag off disables every outstanding link for
    // that LLC instantly, without revoking rows one by one.
    return fail("hosted_checkout_disabled", "Online payment isn't available for this invoice. Please contact the billing office.", 403);
  }

  // ── The token's real expiry: the debt itself ──────────────────────────────
  if (["paid", "void", "write_off"].includes(String(invoice.status))) {
    return fail("invoice_closed", "This invoice is already settled. Nothing is due.", 410);
  }
  const balanceCents = centsOf(invoice.balance);
  if (balanceCents <= 0) {
    return fail("invoice_paid", "This invoice is paid in full. Nothing is due.", 410);
  }

  const stripeKey = resolveStripeKey(llcCode);
  const publishableKey = resolveStripePublishableKey(llcCode);
  if (!stripeKey || !publishableKey) {
    return fail("stripe_unavailable", "Online payment isn't available for this invoice right now. Please contact the billing office.", 503);
  }

  const [{ data: facility }, { data: resident }] = await Promise.all([
    invoice.facility_id
      ? supabase.from("facility").select("id, name, display_name").eq("id", invoice.facility_id).maybeSingle()
      : Promise.resolve({ data: null }),
    invoice.resident_id
      ? supabase.from("resident").select("id, first_name, last_name").eq("id", invoice.resident_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  return {
    ok: true,
    ctx: {
      link,
      invoice,
      llcCode,
      stripeKey,
      publishableKey,
      // Facility comes from the INVOICE, never from the resident (CLAUDE.md
      // source-of-truth map), and the "#NN " prefix is stripped for this
      // external-facing surface.
      facilityName: cleanFacilityName(facility?.name ?? facility?.display_name),
      billerName: String(llc.dba_name ?? "").trim() || String(llc.name ?? "").trim(),
      residentName: residentLabel(resident?.first_name, resident?.last_name),
      balanceCents,
    },
  };
}

/**
 * Validate the amount the family chose. Partial payments are allowed — any
 * amount from $1 up to the CURRENT balance — and the percentage fee is computed
 * on whatever they picked, not on the invoice total.
 */
function resolveAmount(raw: unknown, balanceCents: number): { cents: number } | { error: Response } {
  const cents = raw === undefined || raw === null ? balanceCents : Number(raw);
  if (!Number.isInteger(cents) || cents < MIN_PAYMENT_CENTS) {
    return { error: json({ ok: false, error: "amount_too_small", message: `The smallest payment we can take is ${dollars(MIN_PAYMENT_CENTS)}.` }, 400) };
  }
  if (cents > balanceCents) {
    return { error: json({ ok: false, error: "amount_exceeds_balance", message: `That's more than the ${dollars(balanceCents)} currently due on this invoice.`, balance_cents: balanceCents }, 400) };
  }
  return { cents };
}

/**
 * Retrieve the ConfirmationToken FROM STRIPE and read the method type and card
 * funding off Stripe's own response.
 *
 * This is the whole trust boundary of the fee. Retrieving does not consume the
 * token, so `prepare` and `pay` can both do it — and both DO, because the value
 * that decides the fee must be re-proven at charge time and not carried over
 * from a display-only round trip the browser sat in the middle of.
 */
async function readConfirmationToken(stripeKey: string, confirmationTokenId: unknown) {
  if (!isStripeId(confirmationTokenId)) {
    return { error: json({ ok: false, error: "bad_confirmation_token", message: "We couldn't read your payment details. Please re-enter them." }, 400) };
  }
  const r = await stripeGet(stripeKey, `confirmation_tokens/${encodeURIComponent(confirmationTokenId)}`);
  if (!r.ok || !r.body?.id) {
    return { error: json({ ok: false, error: "confirmation_token_unreadable", message: "We couldn't read your payment details. Please re-enter them." }, 400) };
  }
  const preview = (r.body as any)?.payment_method_preview ?? {};
  const methodType: string | null = typeof preview?.type === "string" ? preview.type : null;
  if (!methodType || !SUPPORTED_METHOD_TYPES.has(methodType)) {
    return { error: json({ ok: false, error: "unsupported_method", message: "We can only take a card or a US bank account here. Please choose one of those." }, 400) };
  }
  const card = preview?.card ?? null;
  const bank = preview?.us_bank_account ?? null;
  return {
    // The VALIDATED id. Callers confirm the PaymentIntent with this value, never
    // with the raw request field, so the format check above is the only way in.
    id: confirmationTokenId,
    methodType,
    // 'credit' | 'debit' | 'prepaid' | 'unknown' — passed through verbatim, and
    // only 'credit' can ever produce a surcharge (see paymentFees.ts).
    cardFunding: typeof card?.funding === "string" ? card.funding : null,
    cardBrand: typeof card?.brand === "string" ? card.brand : null,
    last4: (typeof card?.last4 === "string" ? card.last4 : null) ?? (typeof bank?.last4 === "string" ? bank.last4 : null),
    bankName: typeof bank?.bank_name === "string" ? bank.bank_name : null,
  };
}

/** Human label for the chosen method, for the confirm screen and the receipt. */
function methodLabel(m: { methodType: string; cardFunding: string | null; cardBrand: string | null; last4: string | null; bankName: string | null }): string {
  if (m.methodType === "us_bank_account") {
    return `${m.bankName ?? "Bank account"}${m.last4 ? ` ••••${m.last4}` : ""}`;
  }
  const brand = m.cardBrand ? m.cardBrand.charAt(0).toUpperCase() + m.cardBrand.slice(1) : "Card";
  const kind = m.cardFunding === "credit" ? "credit" : m.cardFunding === "debit" ? "debit" : m.cardFunding === "prepaid" ? "prepaid" : "";
  return `${brand}${kind ? ` ${kind}` : ""}${m.last4 ? ` ••••${m.last4}` : ""}`;
}

/**
 * Find or create the Stripe Customer for this payer on THIS LLC's standalone
 * account, so the same family paying two invoices is one Customer — the
 * prerequisite for save-card / autopay later.
 *
 * Keyed on (llc_id, lower(email)) because a Customer id only means anything on
 * the account it was created on. With no billing email on file we return null
 * and the PaymentIntent is created without a customer: a Customer with no email
 * is not a stable identity, it is just a row.
 */
async function findOrCreateCustomer(
  supabase: ReturnType<typeof createClient>,
  stripeKey: string,
  llcCode: string,
  email: string | null,
  ctx: PayContext,
): Promise<string | null> {
  if (!email) return null;
  const normalized = email.trim().toLowerCase();
  if (!normalized) return null;

  const { data: mapped } = await supabase
    .from("stripe_customer")
    .select("stripe_customer_id")
    .eq("llc_id", llcCode)
    .ilike("email", normalized)
    .maybeSingle();
  if (mapped?.stripe_customer_id) return mapped.stripe_customer_id;

  const form = new URLSearchParams();
  form.set("email", normalized);
  form.set("description", `Invoice payer — ${ctx.residentName}`);
  form.set("metadata[llc_id]", llcCode);
  if (ctx.invoice.resident_id) form.set("metadata[resident_id]", String(ctx.invoice.resident_id));
  // Idempotency-Key means a retried request reuses the same Customer instead of
  // creating a second one for the same family.
  const created = await stripePost(stripeKey, "customers", form, `cust:${llcCode}:${normalized}`);
  const customerId = (created.body as any)?.id;
  if (!created.ok || typeof customerId !== "string") return null;

  // Best-effort cache. A losing race on ux_stripe_customer_llc_email is
  // harmless — the winner's row is the one everyone reads next time, and the
  // Idempotency-Key above means both racers got the SAME Stripe Customer
  // anyway. supabase-js returns the error rather than throwing, so ignoring it
  // here cannot mask a failed payment.
  await supabase
    .from("stripe_customer")
    .insert({ llc_id: llcCode, email: normalized, stripe_customer_id: customerId });

  return customerId;
}

/**
 * The billing email for this invoice, resolved in the SAME order send-invoices
 * resolves the delivery recipient, so the Customer we attach the payment to is
 * the address the invoice was actually sent to.
 */
async function resolvePayerEmail(
  supabase: ReturnType<typeof createClient>,
  invoice: Record<string, any>,
): Promise<string | null> {
  const stored = invoice.delivery_email ? String(invoice.delivery_email).trim() : "";
  if (stored) return stored;

  const [{ data: profile }, { data: alias }, { data: resident }] = await Promise.all([
    invoice.billing_profile_id
      ? supabase.from("billing_profile").select("billing_contact_email, payer_email").eq("id", invoice.billing_profile_id).maybeSingle()
      : Promise.resolve({ data: null }),
    invoice.payer_alias_id
      ? supabase.from("payer_alias").select("invoice_email").eq("id", invoice.payer_alias_id).maybeSingle()
      : Promise.resolve({ data: null }),
    invoice.resident_id
      ? supabase.from("resident").select("responsible_party_email").eq("id", invoice.resident_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  const candidate =
    profile?.billing_contact_email ??
    profile?.payer_email ??
    alias?.invoice_email ??
    resident?.responsible_party_email ??
    null;
  return candidate ? String(candidate).trim() || null : null;
}

// ── Handler ──────────────────────────────────────────────────────────────────

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceKey) return json({ ok: false, error: "server_misconfigured" }, 500);
  const supabase = createClient(supabaseUrl, serviceKey);

  let body: any;
  try { body = await req.json(); } catch { return json({ ok: false, error: "bad_json" }, 400); }

  const action = String(body?.action ?? "");
  const resolved = await loadContext(supabase, body?.token);
  if (!resolved.ok) return resolved.response;
  const ctx = resolved.ctx;

  // ── quote ─────────────────────────────────────────────────────────────────
  // Screen 1. Everything the family sees BEFORE they type a payment method,
  // including the fee POLICY (the exact fee is unknowable until we know whether
  // the card is credit — which is why this is a two-step flow at all).
  if (action === "quote") {
    return json({
      ok: true,
      invoice_number: ctx.invoice.number ?? "",
      facility_clean_name: ctx.facilityName,
      // The header on the hosted page names the LLC that is actually billing —
      // each LLC is its own biller and its own Stripe account, so a single
      // hardcoded org name would misattribute the charge on every other LLC.
      biller_name: ctx.billerName,
      resident_initial_lastname: ctx.residentName,
      care_amount_cents: ctx.balanceCents,   // default: pay it all
      balance_cents: ctx.balanceCents,
      min_payment_cents: MIN_PAYMENT_CENTS,
      due_date: ctx.invoice.due_date ?? null,
      currency: "usd",
      fee_policy_text: FEE_POLICY_TEXT,
      publishable_key: ctx.publishableKey,
    });
  }

  // ── prepare ───────────────────────────────────────────────────────────────
  // Screen 2. The family has entered a payment method, so the funding type is
  // finally knowable. Compute and RETURN the fee — and charge nothing. The
  // family confirms (or switches method) after seeing this.
  if (action === "prepare") {
    const amount = resolveAmount(body?.amount_to_pay_cents, ctx.balanceCents);
    if ("error" in amount) return amount.error;

    const method = await readConfirmationToken(ctx.stripeKey, body?.confirmation_token_id);
    if ("error" in method) return method.error;

    const fee = computeFee(amount.cents, method.methodType, method.cardFunding);
    return json({
      ok: true,
      care_amount_cents: amount.cents,
      fee_cents: fee.fee_cents,
      fee_kind: fee.fee_kind,
      fee_label: fee.fee_label,
      fee_basis_points: fee.fee_basis_points,
      total_cents: fee.total_cents,
      method_type: method.methodType,
      card_funding: method.cardFunding,
      method_label: methodLabel(method),
      // A no-fee outcome is stated positively rather than left blank, so the
      // family can see WHY there is no fee and doesn't assume we forgot it.
      no_fee_reason: fee.fee_cents > 0
        ? null
        : method.methodType === "us_bank_account"
          ? "No fee — bank account"
          : `No fee — ${method.cardFunding === "debit" ? "debit" : method.cardFunding === "prepaid" ? "prepaid" : ""} card`.replace(/\s+/g, " ").trim(),
    });
  }

  // ── pay ───────────────────────────────────────────────────────────────────
  // The charge. Everything is recomputed from scratch here — the amount is
  // re-checked against the LIVE balance, the ConfirmationToken is re-read from
  // Stripe, and the fee is recomputed from that read. Nothing the browser
  // returned from `prepare` is trusted or reused.
  if (action === "pay") {
    const amount = resolveAmount(body?.amount_to_pay_cents, ctx.balanceCents);
    if ("error" in amount) return amount.error;

    // ── Double-submit guard (compare-and-swap) ────────────────────────────
    // Claim the link before any Stripe call. Postgres row locking makes the
    // conditional UPDATE atomic, so exactly one concurrent request wins; a
    // claim older than IN_FLIGHT_STALE_MS belonged to a crashed request and is
    // reclaimable, so a dropped connection never bricks the link.
    const staleIso = new Date(Date.now() - IN_FLIGHT_STALE_MS).toISOString();
    const { data: claimed } = await supabase
      .from("invoice_pay_link")
      .update({ pay_in_flight_at: new Date().toISOString() })
      .eq("id", ctx.link.id)
      .or(`pay_in_flight_at.is.null,pay_in_flight_at.lt.${staleIso}`)
      .select("id");
    if (!claimed || claimed.length === 0) {
      return json({ ok: false, error: "already_in_flight", message: "We're still processing your payment. Please wait a moment before trying again." }, 409);
    }
    // Release the claim on every failure path so the family can immediately fix
    // a declined card and retry.
    const release = () => supabase.from("invoice_pay_link").update({ pay_in_flight_at: null }).eq("id", ctx.link.id);

    const method = await readConfirmationToken(ctx.stripeKey, body?.confirmation_token_id);
    if ("error" in method) { await release(); return method.error; }

    const fee = computeFee(amount.cents, method.methodType, method.cardFunding);

    const payerEmail = await resolvePayerEmail(supabase, ctx.invoice);
    const customerId = await findOrCreateCustomer(supabase, ctx.stripeKey, ctx.llcCode, payerEmail, ctx);

    // ── PaymentIntent ─────────────────────────────────────────────────────
    // amount = care + fee. The SPLIT travels in metadata, and stripe-webhook
    // reads care_amount_cents from there rather than re-deriving it — so the
    // accounting_payment row posts the CARE portion and the fee never lands on
    // the resident's balance.
    const form = new URLSearchParams();
    form.set("amount", String(fee.total_cents));
    form.set("currency", "usd");
    form.set("confirm", "true");
    form.set("confirmation_token", method.id);
    // OFFER both methods, don't narrow to the chosen one. Stripe requires the
    // PaymentIntent's payment_method_types to MATCH the set the Payment Element
    // was created with (PayPage.jsx: paymentMethodTypes: ['card',
    // 'us_bank_account']) — narrowing to method.methodType made every ACH
    // confirm fail with "The provided payment_method_types (["us_bank_account"])
    // does not match the expected payment_method_types". The confirmation_token
    // still pins which of the two is actually charged, so the fee read in
    // readConfirmationToken is unaffected.
    form.set("payment_method_types[0]", "card");
    form.set("payment_method_types[1]", "us_bank_account");
    form.set("return_url", `${PORTAL_BASE}/pay/${ctx.link.token}`);
    form.set("description", `Invoice ${ctx.invoice.number ?? ctx.invoice.id} — ${ctx.residentName}`);
    if (customerId) form.set("customer", customerId);

    form.set("metadata[invoice_id]", String(ctx.invoice.id));
    form.set("metadata[invoice_number]", String(ctx.invoice.number ?? ""));
    form.set("metadata[llc_id]", ctx.llcCode);
    form.set("metadata[resident_id]", ctx.invoice.resident_id ? String(ctx.invoice.resident_id) : "");
    form.set("metadata[pay_token_id]", ctx.link.token);
    form.set("metadata[care_amount_cents]", String(amount.cents));
    form.set("metadata[fee_cents]", String(fee.fee_cents));
    form.set("metadata[fee_kind]", fee.fee_kind);
    form.set("metadata[fee_basis_points]", String(fee.fee_basis_points));
    form.set("metadata[card_funding]", method.cardFunding ?? "");

    // Idempotency-Key: a retried POST (double tap, flaky network) returns the
    // SAME PaymentIntent instead of charging twice. Keyed on token +
    // confirmation token + amount, so a genuine second payment on the same link
    // — a family paying twice toward one balance — uses a different key and is
    // allowed through.
    const idemKey = `pay:${ctx.link.token}:${method.id}:${fee.total_cents}`;
    const pi = await stripePost(ctx.stripeKey, "payment_intents", form, idemKey);
    const intent = (pi.body as any) ?? {};

    if (!pi.ok) {
      await release();
      const err = intent?.error ?? {};
      return json({
        ok: false,
        error: "payment_failed",
        message: err?.message ?? "We couldn't complete that payment. Please check your details or try another payment method.",
        decline_code: err?.decline_code ?? null,
        stripe_code: err?.code ?? null,
      }, 402);
    }

    const status = String(intent?.status ?? "");

    // 3DS / bank verification. Hand back the client_secret (designed for the
    // browser) so the page can run stripe.handleNextAction(); the claim is
    // released because the family is about to act again.
    if (status === "requires_action" || status === "requires_confirmation") {
      await release();
      return json({
        ok: true,
        status,
        requires_action: true,
        client_secret: intent?.client_secret ?? null,
        payment_intent_id: intent?.id ?? null,
        care_amount_cents: amount.cents,
        fee_cents: fee.fee_cents,
        fee_kind: fee.fee_kind,
        total_cents: fee.total_cents,
      });
    }

    // succeeded (card) or processing (ACH — money has NOT settled yet, and no
    // payment row exists until stripe-webhook sees payment_intent.succeeded).
    const accepted = status === "succeeded" || status === "processing";
    if (!accepted) {
      await release();
      return json({ ok: false, error: "payment_not_completed", status, message: "That payment didn't go through. Please try again or use another payment method." }, 402);
    }

    // Stamp the link. status stays 'issued' ON PURPOSE: partial payments are
    // allowed, so a link must keep working until the BALANCE is gone — which
    // loadContext re-checks against the live invoice on every request. used_at
    // records the first successful use, not the death of the token.
    await supabase.from("invoice_pay_link").update({
      pay_in_flight_at: null,
      used_at: ctx.link.used_at ?? new Date().toISOString(),
      last_payment_intent_id: intent?.id ?? null,
      stripe_customer_id: customerId ?? ctx.link.stripe_customer_id ?? null,
    }).eq("id", ctx.link.id);

    return json({
      ok: true,
      status,
      requires_action: false,
      payment_intent_id: intent?.id ?? null,
      care_amount_cents: amount.cents,
      fee_cents: fee.fee_cents,
      fee_kind: fee.fee_kind,
      fee_label: fee.fee_label,
      total_cents: fee.total_cents,
      method_label: methodLabel(method),
      invoice_number: ctx.invoice.number ?? "",
      facility_clean_name: ctx.facilityName,
      resident_initial_lastname: ctx.residentName,
      // ACH is not money yet. Say so plainly rather than implying settlement.
      settlement_note: method.methodType === "us_bank_account"
        ? "Bank payments take 3–5 business days to clear. We'll apply it to the invoice once it settles."
        : null,
    });
  }

  // ── receipt ───────────────────────────────────────────────────────────────
  // A PDF with the surcharge on its OWN line — a card-network requirement, not
  // a formatting preference: a surcharge must be disclosed as a separate line
  // item, never folded into the amount.
  //
  // Rendered from the PaymentIntent rather than from accounting_payment,
  // because an ACH payment has no payment row yet (and may never get one if it
  // bounces) but the family is entitled to a receipt the moment they pay.
  if (action === "receipt") {
    const piId = body?.payment_intent_id;
    if (!isStripeId(piId)) return json({ ok: false, error: "bad_payment_intent" }, 400);

    const r = await stripeGet(ctx.stripeKey, `payment_intents/${encodeURIComponent(piId)}`);
    const intent = (r.body as any) ?? {};
    if (!r.ok || !intent?.id) return json({ ok: false, error: "payment_intent_unreadable" }, 404);

    // The token presenting the receipt must be the token that made the payment.
    // Without this, any live link on the same LLC could pull any other payer's
    // receipt by guessing a PaymentIntent id.
    if (String(intent?.metadata?.pay_token_id ?? "") !== ctx.link.token) {
      return json({ ok: false, error: "receipt_not_for_this_link" }, 403);
    }

    const careCents = Number(intent?.metadata?.care_amount_cents ?? 0);
    const feeCents = Number(intent?.metadata?.fee_cents ?? 0);
    const feeKind = String(intent?.metadata?.fee_kind ?? "none") as keyof typeof FEE_LABELS;
    const totalCents = Number(intent?.amount ?? careCents + feeCents);

    const pdfBase64 = await renderReceiptPdf({
      llcName: ctx.llcCode,
      invoiceNumber: String(ctx.invoice.number ?? ""),
      facility: ctx.facilityName,
      resident: ctx.residentName,
      paymentIntentId: String(intent.id),
      paidAtIso: intent?.created ? new Date(intent.created * 1000).toISOString() : new Date().toISOString(),
      careCents,
      feeCents,
      feeLabel: FEE_LABELS[feeKind] ?? FEE_LABELS.none,
      totalCents,
      status: String(intent?.status ?? ""),
    });

    return json({
      ok: true,
      pdf_base64: pdfBase64,
      filename: `receipt-${ctx.invoice.number || intent.id}.pdf`,
    });
  }

  return json({ ok: false, error: "unknown_action" }, 400);
});

// ── Receipt PDF ──────────────────────────────────────────────────────────────
// pdf-lib is imported DYNAMICALLY so the quote/prepare/pay path — which is every
// request except the last one — never pays its cold-start cost. Same renderer
// family as render-invoice-pdf / render-payment-receipt.

async function renderReceiptPdf(r: {
  llcName: string;
  invoiceNumber: string;
  facility: string;
  resident: string;
  paymentIntentId: string;
  paidAtIso: string;
  careCents: number;
  feeCents: number;
  feeLabel: string;
  totalCents: number;
  status: string;
}): Promise<string> {
  const { PDFDocument, StandardFonts, rgb } = await import("https://esm.sh/pdf-lib@1.17.1");

  const GREEN = rgb(0.176, 0.424, 0.302);
  const DARK = rgb(0.13, 0.13, 0.13);
  const GRAY = rgb(0.45, 0.45, 0.45);

  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]); // US Letter
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  const text = (s: string, x: number, y: number, size = 10, f = font, color = DARK) =>
    page.drawText(s, { x, y, size, font: f, color });
  const right = (s: string, xRight: number, y: number, size = 10, f = font, color = DARK) =>
    page.drawText(s, { x: xRight - f.widthOfTextAtSize(s, size), y, size, font: f, color });

  page.drawRectangle({ x: 0, y: 742, width: 612, height: 50, color: GREEN });
  text("PAYMENT RECEIPT", 54, 760, 16, bold, rgb(1, 1, 1));

  let y = 706;
  const paidLabel = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles", month: "short", day: "numeric", year: "numeric",
    hour: "numeric", minute: "2-digit", hour12: true,
  }).format(new Date(r.paidAtIso));

  const rows: Array<[string, string]> = [
    ["Invoice", r.invoiceNumber || "—"],
    ["Facility", r.facility || "—"],
    ["Resident", r.resident],
    ["Date", paidLabel],
    ["Reference", r.paymentIntentId],
  ];
  for (const [k, v] of rows) {
    text(k, 54, y, 10, bold, GRAY);
    text(v, 170, y, 10);
    y -= 18;
  }

  y -= 16;
  page.drawLine({ start: { x: 54, y }, end: { x: 558, y }, thickness: 1, color: GREEN });
  y -= 26;

  // THE SEPARATE SURCHARGE LINE. Care and fee are printed as two distinct
  // amounts; do not merge them into one "amount paid" figure.
  text("Care payment", 54, y, 11, bold);
  right(dollars(r.careCents), 558, y, 11, bold);
  y -= 20;

  if (r.feeCents > 0) {
    text(r.feeLabel, 54, y, 11);
    right(dollars(r.feeCents), 558, y, 11);
    y -= 20;
  } else {
    text("Fee", 54, y, 11, font, GRAY);
    right("$0.00", 558, y, 11, font, GRAY);
    y -= 20;
  }

  y -= 6;
  page.drawLine({ start: { x: 54, y }, end: { x: 558, y }, thickness: 1, color: rgb(0.8, 0.8, 0.8) });
  y -= 22;
  text("Total charged", 54, y, 12, bold);
  right(dollars(r.totalCents), 558, y, 12, bold);

  y -= 40;
  if (r.status === "processing") {
    text("Bank payments take 3–5 business days to clear. This receipt confirms the payment was submitted.", 54, y, 9, font, GRAY);
    y -= 14;
  }
  if (r.feeCents > 0 && r.feeLabel === FEE_LABELS.card_surcharge) {
    text("The credit card surcharge shown above is not greater than our cost of accepting the card.", 54, y, 9, font, GRAY);
    y -= 14;
  }
  text(`Paid to ${r.llcName}. Only the care payment is applied to the invoice balance.`, 54, y, 9, font, GRAY);

  const bytes = await doc.save();
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(bin);
}
