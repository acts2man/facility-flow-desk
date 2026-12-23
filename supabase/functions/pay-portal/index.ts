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
//              -> what to show the family before they type anything, including
//                 every open invoice on the account (see TWO MODES below).
//   prepare  { token, confirmation_token_id, amount_to_pay_cents? | allocations? }
//              -> the fee for THIS method and THIS amount. Charges nothing.
//   pay      { token, confirmation_token_id, amount_to_pay_cents | allocations }
//              -> recompute the fee from scratch, create/find the Stripe
//                 Customer, create + confirm the PaymentIntent.
//   receipt  { token, payment_intent_id }
//              -> PDF receipt with the surcharge on its OWN line.
//
// ── AUTOPAY ACTIONS (enrollment ONLY — nothing here charges anything) ───────
//   autopay_consent  { token, charge_day_of_month }
//              -> the exact authorization sentence to DISPLAY for that day.
//                 Composed here so the wording shown and the wording stored
//                 cannot drift. Accepts either a pay token or an enroll token.
//   enroll_quote     { token }            (enroll token)
//              -> what the standalone /enroll/<token> page shows on load.
//   enroll_only      { token, confirmation_token_id, charge_day_of_month,
//                      consent_text }     (enroll token)
//              -> a SetupIntent, NOT a PaymentIntent. Saves the method
//                 off_session and records the enrollment. No invoice, no money.
//   enroll_finalize  { token, setup_intent_id }     (enroll token)
//   autopay_finalize { token, payment_intent_id }   (pay token)
//              -> re-read the intent server-side after the browser finished a
//                 next-action step (3DS, bank login, microdeposits) and settle
//                 the enrollment row's status from Stripe's own answer.
//
// The `pay` action also takes optional { save_for_autopay, charge_day_of_month,
// consent_text }: when set it adds setup_future_usage='off_session' to the
// PaymentIntent so the method is saved to the Customer, then records the
// enrollment after the confirm.
//
// WHAT NO AUTOPAY CODE PATH IN THIS FILE DOES: charge a saved method. There is
// no scheduler here and no off-session confirm. PR2 owns the recurring charge;
// PR3 owns decline handling. This file only SAVES methods and RECORDS consent.
//
// ── PNI ACTIONS (a second payable: the personal-needs running account) ──────
//   pni_quote    { token }                                    (pni token)
//   pni_prepare  { token, confirmation_token_id, amount_to_pay_cents? }
//   pni_pay      { token, confirmation_token_id, amount_to_pay_cents }
//              -> the same three-step flow against a resident's PNI balance
//                 instead of an invoice. The token resolves through
//                 pni_pay_link, the amount comes from get_pni_outstanding
//                 (never recomputed), and there is NO autopay on this rail.
//                 Dispatched before loadContext so the two payables cannot
//                 reach each other's code. See handlePniAction.
//
// ── TWO MODES, AND TWO PLACES MONEY LANDS ───────────────────────────────────
// A link is issued for ONE invoice, but the payer usually owes more than that
// invoice, and the cap used to be that invoice's balance. `quote` now answers
// with the whole ACCOUNT — every open invoice for the SAME resident and the
// SAME payer alias, which is exactly the set `cascade_payment_to_oldest()` can
// reach — and both paying actions accept either:
//
//   SIMPLE   { amount_to_pay_cents }  — one amount, from $1 up to the ACCOUNT
//     balance. Recorded against the link's invoice and NOTHING here splits it:
//     the database's own cascade applies the surplus to the resident's oldest
//     unpaid invoices for that payer, oldest first, one linked row each. The
//     cap is the account balance rather than infinity because past that line an
//     amount is a typo, not a payment — "150000" in an uncapped box is a
//     $150,000 card charge with nowhere to land.
//
//   CHOSEN   { allocations: [{ invoice_id, amount_cents }] } — the payer picked
//     invoices and amounts, so there is nothing for the cascade to infer. The
//     selection is validated here AND by `record_portal_payment(p_dry_run =>
//     true)` before Stripe is called at all, travels on the PaymentIntent, and
//     is written by stripe-webhook through that same RPC in ONE transaction:
//     every invoice credited or none.
//
// The client STILL never names an invoice it was not handed. `allocations` may
// only reference invoices from the account `quote` returned for this token —
// resolveSelection refuses anything else without saying whether the id exists —
// so rule 1 above is intact: the token, not the browser, decides the reachable
// set.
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
// anonymous).
// ============================================================================

import { createClient } from "jsr:@supabase/supabase-js@2";
import { resolveStripeKey } from "../_shared/resolveStripeKey.ts";
import { resolveStripePublishableKey } from "../_shared/resolveStripePublishableKey.ts";
import { computeFee, FEE_POLICY_TEXT, FEE_LABELS } from "../_shared/paymentFees.ts";
import {
  ACH_PENDING_VERIFICATION_MESSAGE,
  ACH_PENDING_VERIFICATION_NOTE,
  autopayMethodLabel,
  buildConsentText,
  describeStripeMethod,
  MAX_CHARGE_DAY,
  MIN_CHARGE_DAY,
  parseChargeDay,
} from "../_shared/autopay.ts";
import { invoiceAutopayBinding } from "../_shared/autopayBinding.ts";
import {
  type Account,
  type AllocationMode,
  type AllocationRow,
  ALLOCATION_KEY_PREFIX,
  ALLOCATION_MODE_KEY,
  allocationsForRpc,
  buildAccount,
  cascadableExcessCents,
  decodeAllocation,
  encodeAllocation,
  previewCascade,
  resolveSelection,
  skippedOlderInvoice,
} from "../_shared/accountPayment.ts";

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

/**
 * Today's calendar date in America/Los_Angeles as 'YYYY-MM-DD'.
 *
 * Deno runs in UTC, so `new Date().toISOString().slice(0,10)` is "tomorrow"
 * between ~4pm PT and midnight — which would age an invoice a day early on the
 * payer's screen. Mirrors todayLA() in src/lib/dateLA.js and the same helper in
 * stripe-webhook. See CLAUDE.md timezone rule.
 */
const todayLA = (): string =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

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

/**
 * Stripe refused a create-and-confirm. Say so in the function logs.
 *
 * When Stripe rejects the CREATE call there is no PaymentIntent, so there is
 * nothing to read back in the Dashboard either, and the 402 the browser gets is
 * deliberately vague. Without this line a failed charge leaves no record of its
 * cause ANYWHERE — which is exactly why the Aug 25 2026 ACH failures on
 * LLC-0001 could not be diagnosed after the fact. Codes and the Stripe message
 * only: no card details, no bank details, no payer identity.
 */
function logStripeFailure(
  where: string,
  llcCode: string,
  methodType: string,
  status: number,
  err: Record<string, any>,
): void {
  console.error(
    `[pay-portal] ${where} rejected` +
      ` llc=${llcCode} method=${methodType} http=${status}` +
      ` type=${err?.type ?? "-"} code=${err?.code ?? "-"} param=${err?.param ?? "-"}` +
      ` decline_code=${err?.decline_code ?? "-"} message=${err?.message ?? "-"}`,
  );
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
  /**
   * May the payer of THIS invoice save their method for autopay?
   *
   * EVERY PAYER TYPE MAY — MasterCare, CalAIM, Kaiser, ILS, ASC, Alta, Sutter,
   * Private Pay, Charity. There is no payer class test here any more; the one
   * that shipped in PR3a was never asked for and is gone.
   *
   * What remains is the binding, and it is not a policy about who deserves
   * autopay — it is the mechanical question "is there something to bind this
   * authorization TO?". invoiceAutopayBinding() answers it: the invoice must
   * name a resident, a billing profile, and the alias that profile carries. An
   * invoice missing any of them cannot produce a row upsert_resident_autopay
   * would accept, so offering the checkbox would be offering something the
   * server could not honour.
   *
   * The rule that keeps one payer's saved method off another payer's invoice
   * lives in ../_shared/autopayBinding.ts and is enforced on the row, not here.
   */
  autopayEligible: boolean;
  /**
   * THE WHOLE ACCOUNT, not just the invoice on the link.
   *
   * Every open invoice for the SAME resident and the SAME payer alias, in the
   * order `cascade_payment_to_oldest()` credits them — which is both the set a
   * payer may choose from and the ceiling on what they may send. Resolved on
   * this one path so `quote`, `prepare` and `pay` cannot disagree about either.
   *
   * The payer scope is the safety rule, not a nicety: a Kaiser balance must
   * never surface on a Private Pay link, `record_portal_payment` refuses a
   * selection spanning two payers, and the cascade would not credit one.
   *
   * See ../_shared/accountPayment.ts.
   */
  account: Account;
}

type Ctx = { ok: true; ctx: PayContext } | { ok: false; response: Response };

/**
 * The account behind one pay link.
 *
 * ── BEST-EFFORT, LIKE readPendingCents ────────────────────────────────────
 * Any failure — no resident, no payer alias, a read error — degrades to an
 * account of exactly this one invoice, which is byte-for-byte the behaviour
 * that shipped before this existed: pay this invoice, capped at its balance.
 * Paying more is a courtesy and it must never be able to stop someone paying
 * the invoice they came here for.
 *
 * An invoice with no resident_id or no payer_alias_id is not an error to log:
 * the cascade and the RPC both key on BOTH, so there is no account to widen to
 * and no query worth making.
 */
async function loadAccount(
  supabase: ReturnType<typeof createClient>,
  invoice: Record<string, any>,
  balanceCents: number,
): Promise<Account> {
  const alone: Account = {
    invoices: [],
    targets: [],
    totalCents: balanceCents,
    invoiceCount: 1,
  };
  if (!invoice?.resident_id || !invoice?.payer_alias_id) return alone;
  try {
    const { data, error } = await supabase
      .from("accounting_invoice")
      .select("id, number, period_start, period_end, due_date, created_at, balance, status, is_soft_deleted, voided_at, llc_id")
      .eq("resident_id", invoice.resident_id)
      .eq("payer_alias_id", invoice.payer_alias_id)
      .limit(300);
    if (error) {
      console.error(`[pay-portal] account read failed: ${error.message}`);
      return alone;
    }
    return buildAccount(invoice as any, (data ?? []) as any[], balanceCents, todayLA());
  } catch (e) {
    console.error(`[pay-portal] account read threw: ${(e as Error)?.message}`);
    return alone;
  }
}

/** The account as the wire shape the hosted page's invoice chooser reads. */
const accountInvoicesJson = (account: Account) =>
  account.invoices.map((inv) => ({
    invoice_id: inv.id,
    number: inv.number,
    period: inv.periodLabel,
    due_date: inv.dueDate,
    balance_cents: inv.balanceCents,
    days_overdue: inv.daysOverdue,
    is_link_invoice: inv.isLinkInvoice,
  }));

/**
 * A short, deterministic digest of an allocation, for the Stripe idempotency
 * key. Not a security boundary — it only has to differ when the selection
 * differs, so a 32-bit FNV-1a over "id:cents|id:cents" is enough and keeps the
 * key inside Stripe's 255-character limit.
 */
function allocationFingerprint(rows: AllocationRow[]): string {
  const s = rows.map((r) => `${r.invoiceId}:${r.amountCents}`).join("|");
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

/**
 * ── WHAT THE RECEIPT SAYS THE PAYMENT COVERED ────────────────────────────────
 * Read from the accounting_payment rows themselves whenever they exist, so the
 * receipt states what the database DID, not what this function predicted it
 * would do. Both write paths produce the same shape — one parent row carrying
 * the PaymentIntent id, and every other row pointing at it through
 * `cascaded_from_payment_id` — whether the rows came from
 * `cascade_payment_to_oldest()` or from `record_portal_payment()`.
 *
 * `settled: false` is the ACH case and it is not a failure: an ACH debit sits
 * at 'processing' for 3-5 business days and NO payment row exists until
 * stripe-webhook sees it succeed. There the allocation carried on the intent is
 * the honest answer, and the receipt says "will be applied to" rather than
 * claiming money has already moved.
 */
async function appliedInvoices(
  supabase: ReturnType<typeof createClient>,
  paymentIntentId: string,
  metadata: Record<string, unknown> | null | undefined,
): Promise<{ rows: AllocationRow[]; settled: boolean }> {
  const fromMetadata = async (): Promise<{ rows: AllocationRow[]; settled: boolean }> => {
    const planned = decodeAllocation(metadata);
    if (planned.length === 0) return { rows: [], settled: false };
    const { data } = await supabase
      .from("accounting_invoice")
      .select("id, number")
      .in("id", planned.map((r) => r.invoiceId));
    const numbers = new Map<string, string>((data ?? []).map((i: any) => [String(i.id), String(i.number ?? "") || "(unnumbered)"] as [string, string]));
    return {
      rows: planned.map((r) => ({
        invoiceId: r.invoiceId,
        number: numbers.get(r.invoiceId) ?? "(unnumbered)",
        amountCents: r.amountCents,
      })),
      settled: false,
    };
  };

  try {
    const { data: parent } = await supabase
      .from("accounting_payment")
      .select("id, invoice_id, amount, is_soft_deleted")
      .eq("transaction_id", paymentIntentId)
      .limit(1)
      .maybeSingle();
    if (!parent || parent.is_soft_deleted) return await fromMetadata();

    const { data: children } = await supabase
      .from("accounting_payment")
      .select("id, invoice_id, amount, is_soft_deleted, created_at")
      .eq("cascaded_from_payment_id", parent.id)
      .order("created_at");

    const rowsRaw = [parent, ...(children ?? [])].filter((r: any) => r && !r.is_soft_deleted);
    const { data: invoices } = await supabase
      .from("accounting_invoice")
      .select("id, number")
      .in("id", Array.from(new Set(rowsRaw.map((r: any) => String(r.invoice_id)).filter(Boolean))));
    const numbers = new Map<string, string>((invoices ?? []).map((i: any) => [String(i.id), String(i.number ?? "") || "(unnumbered)"] as [string, string]));

    return {
      rows: rowsRaw.map((r: any) => ({
        invoiceId: String(r.invoice_id),
        number: numbers.get(String(r.invoice_id)) ?? "(unnumbered)",
        amountCents: centsOf(r.amount),
      })),
      settled: true,
    };
  } catch (e) {
    console.error(`[pay-portal] applied-invoice read failed for ${paymentIntentId}: ${(e as Error)?.message}`);
    return await fromMetadata();
  }
}

/** An allocation as the wire shape the page and the receipt read. */
const allocationJson = (rows: AllocationRow[]) =>
  rows.map((r) => ({ invoice_id: r.invoiceId, invoice_number: r.number, amount_cents: r.amountCents }));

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
    .select("id, number, status, balance, total, amount_paid, period_start, period_end, created_at, llc_id, facility_id, resident_id, billing_profile_id, payer_alias_id, delivery_email, due_date")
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

  // The payer_alias lookup that used to sit here is GONE. Its only consumer was
  // the category test, and category no longer decides anything.
  const [{ data: facility }, { data: resident }] = await Promise.all([
    invoice.facility_id
      ? supabase.from("facility").select("id, name, display_name").eq("id", invoice.facility_id).maybeSingle()
      : Promise.resolve({ data: null }),
    invoice.resident_id
      ? supabase.from("resident").select("id, first_name, last_name").eq("id", invoice.resident_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  // Binding presence, and nothing else. Decided on the one path every pay-token
  // request goes through, so `quote`, `pay` and `autopay_finalize` cannot
  // disagree about this invoice — they read one verdict off one context rather
  // than each deciding for itself.
  const autopayEligible = invoiceAutopayBinding(invoice) !== null;

  // What this payer actually owes, across every invoice one payment from this
  // link could reach. Never wider than one resident and one payer alias.
  const account = await loadAccount(supabase, invoice, balanceCents);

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
      autopayEligible,
      billerName: String(llc.dba_name ?? "").trim() || String(llc.name ?? "").trim(),
      residentName: residentLabel(resident?.first_name, resident?.last_name),
      balanceCents,
      account,
    },
  };
}

/**
 * Validate a single amount (SIMPLE mode).
 *
 * ── THE CAP IS THE ACCOUNT, NOT THE INVOICE — AND NOT INFINITY ─────────────
 * Any amount from $1 up to everything this payer owes on this account. Above
 * the link's own invoice the surplus is not refused, because
 * `cascade_payment_to_oldest()` applies it to the resident's oldest unpaid
 * invoices for the same payer; capping at one invoice's balance was actively
 * preventing payers from clearing arrears their own statement shows them.
 *
 * Above the WHOLE account balance is still refused, deliberately. Past that
 * line an amount is not a payment, it is a typo: "150000" typed into a box with
 * no ceiling is a $150,000 card charge, and the money would have nowhere to
 * land — the cascade would exhaust every open invoice and leave the rest
 * sitting as an overpayment credit.
 *
 * `balanceCents` remains the DEFAULT (an omitted amount pays this invoice), and
 * the percentage fee is still computed on whatever they picked.
 */
function resolveAmount(
  raw: unknown,
  balanceCents: number,
  accountBalanceCents: number,
): { cents: number } | { error: Response } {
  // Never below the invoice balance: an account read that failed or came back
  // short must not narrow what a payer may pay for the invoice in front of them.
  const capCents = Math.max(balanceCents, accountBalanceCents);
  const cents = raw === undefined || raw === null ? balanceCents : Number(raw);
  if (!Number.isInteger(cents) || cents < MIN_PAYMENT_CENTS) {
    return { error: json({ ok: false, error: "amount_too_small", message: `The smallest payment we can take is ${dollars(MIN_PAYMENT_CENTS)}.` }, 400) };
  }
  if (cents > capCents) {
    return { error: json({ ok: false, error: "amount_exceeds_balance", message: `That's more than the ${dollars(capCents)} owed on this account.`, balance_cents: balanceCents, account_balance_cents: capCents }, 400) };
  }
  return { cents };
}

/**
 * ── ONE REQUEST, ONE ANSWER, TWO MODES ──────────────────────────────────────
 * The single place a request body becomes "this much money, against these
 * invoices". `prepare` and `pay` both go through it, so the fee the payer is
 * shown and the charge they authorise cannot be built from different readings
 * of the same body.
 *
 * `allocations` present -> CHOSEN. The payer picked invoices and amounts; the
 *   list is validated against the account this token resolves to, and the
 *   charge is their sum. `record_portal_payment` writes it verbatim later.
 * otherwise            -> SIMPLE. One amount against the link's invoice, and
 *   the rows past the first are what the database's cascade will add. Those
 *   rows are a PREDICTION for display; nothing acts on them.
 */
interface PaymentRequest {
  cents: number;
  mode: AllocationMode;
  allocation: AllocationRow[];
}

function resolvePaymentRequest(ctx: PayContext, body: any): PaymentRequest | { error: Response } {
  if (body?.allocations !== undefined && body?.allocations !== null) {
    const selection = resolveSelection(body.allocations, ctx.account);
    if (!selection.ok) {
      return { error: json({ ok: false, error: selection.error, message: selection.message }, 400) };
    }
    if (selection.totalCents < MIN_PAYMENT_CENTS) {
      return { error: json({ ok: false, error: "amount_too_small", message: `The smallest payment we can take is ${dollars(MIN_PAYMENT_CENTS)}.` }, 400) };
    }
    return { cents: selection.totalCents, mode: "chosen", allocation: selection.rows };
  }

  const amount = resolveAmount(body?.amount_to_pay_cents, ctx.balanceCents, ctx.account.totalCents);
  if ("error" in amount) return { error: amount.error };

  return {
    cents: amount.cents,
    mode: "cascade",
    allocation: previewCascade({
      linkInvoiceId: String(ctx.invoice.id),
      linkInvoiceNumber: String(ctx.invoice.number ?? ""),
      amountCents: amount.cents,
      excessCents: cascadableExcessCents({
        amountCents: amount.cents,
        invoiceTotalCents: centsOf(ctx.invoice.total),
        invoiceAmountPaidCents: centsOf(ctx.invoice.amount_paid),
      }),
      targets: ctx.account.targets,
    }),
  };
}

/**
 * Ask the DATABASE whether a chosen selection is payable, before Stripe is
 * touched.
 *
 * `record_portal_payment(p_dry_run => true)` runs the identical validation the
 * writing call will run — void invoices, amounts above a balance, a total that
 * does not match the charge, a selection spanning two payers — against balances
 * as they are right now, and writes nothing. Its exception messages are written
 * for a payer to read, so they are passed through rather than replaced.
 *
 * A dry run that cannot be reached is NOT treated as a failure: the same
 * validation runs again inside the transaction that writes the rows, so a
 * transient RPC error here would only stop a payment the database would have
 * accepted. It is logged and the charge proceeds.
 */
async function dryRunSelection(
  supabase: ReturnType<typeof createClient>,
  rows: AllocationRow[],
  totalCents: number,
  methodType: string,
): Promise<{ error: Response } | null> {
  const { error } = await supabase.rpc("record_portal_payment", {
    p_allocations: allocationsForRpc(rows),
    p_total: totalCents / 100,
    p_method: methodType === "us_bank_account" ? "ach" : "card",
    p_reference: null,
    p_payment_date: null,
    p_notes: null,
    p_dry_run: true,
  });
  if (!error) return null;

  // Postgres raise-exception messages arrive as `message`. They are payer-safe
  // by construction (they name invoice numbers and amounts, nothing else), and
  // a generic replacement would hide the one fact the payer needs: which
  // invoice moved and by how much.
  const detail = String(error.message ?? "").trim();
  const looksLikeGuard = /invoice|payer|resident|amount|selected|paid/i.test(detail);
  if (!looksLikeGuard) {
    console.error(`[pay-portal] record_portal_payment dry run unavailable: ${detail}`);
    return null;
  }
  return {
    error: json({
      ok: false,
      error: "selection_rejected",
      message: `${detail.replace(/\s+/g, " ")} Please reload the page and try again.`,
    }, 400),
  };
}

/**
 * ── PENDING BANK PAYMENTS — A DISPLAY LINE, AND NOTHING MORE ────────────────
 * An ACH debit sits at Stripe status 'processing' for 3-5 business days, and no
 * accounting_payment row exists until stripe-webhook sees
 * payment_intent.succeeded. That is CORRECT and is not changed here: the debit
 * can still bounce, and posting it early would understate the invoice.
 *
 * What these two functions add is the missing SENTENCE — "we have your payment,
 * it is clearing" — so a family who already paid does not reload the page,
 * still see the full balance, and reasonably pay a second time.
 *
 * Neither function touches accounting_invoice.balance or accounting_payment.
 */

/**
 * The care cents currently pending on an invoice.
 *
 * Reads v_invoice_pending_payment, which is where the "currently pending"
 * predicate lives — not-yet-settled AND younger than the staleness window. This
 * function deliberately does NOT restate either half: the CRM invoice view
 * reads the same view, and a second copy of the rule here is how the two
 * screens would start telling a family and the billing office different numbers
 * for one invoice.
 *
 * A read failure returns 0, which degrades to exactly today's behaviour (the
 * pay page shows the balance and no pending line). A display aid must never be
 * able to block someone from paying their bill.
 */
async function readPendingCents(
  supabase: ReturnType<typeof createClient>,
  invoiceId: string,
): Promise<number> {
  const { data, error } = await supabase
    .from("v_invoice_pending_payment")
    .select("care_amount_cents")
    .eq("invoice_id", invoiceId);
  if (error) {
    console.error(`[pay-portal] pending-payment read failed: ${error.message}`);
    return 0;
  }
  return (data ?? []).reduce(
    (sum: number, row: any) => sum + Number(row?.care_amount_cents ?? 0),
    0,
  );
}

/**
 * Record an in-flight payment for display.
 *
 * ── BEST-EFFORT, ALWAYS ─────────────────────────────────────────────────────
 * Same posture as recordAutopayEnrollment: by the time this runs the family's
 * payment has ALREADY been accepted by Stripe. Nothing here may fail or alter
 * that payment, so every failure is logged and swallowed. The worst case is the
 * pre-existing behaviour — a pending payment nobody can see — which is strictly
 * better than an error screen over a payment that went through.
 *
 * A duplicate payment_intent_id trips the table's unique index and comes back
 * as an error; that is the desired end state (the row is already there), so it
 * is logged like any other and changes nothing.
 */
async function recordPendingPayment(
  supabase: ReturnType<typeof createClient>,
  args: {
    invoiceId: string;
    paymentIntentId: string;
    llcCode: string;
    careAmountCents: number;
    feeCents: number;
    methodKind: string;
  },
): Promise<void> {
  try {
    const { error } = await supabase.from("invoice_pending_payment").insert({
      invoice_id: args.invoiceId,
      payment_intent_id: args.paymentIntentId,
      llc_id: args.llcCode,
      care_amount_cents: args.careAmountCents,
      fee_cents: args.feeCents,
      method_kind: args.methodKind,
    });
    if (error) {
      console.error(`[pay-portal] pending-payment write failed for ${args.paymentIntentId}: ${error.message}`);
    }
  } catch (e) {
    console.error(`[pay-portal] pending-payment write threw for ${args.paymentIntentId}: ${(e as Error)?.message}`);
  }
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
interface ConfirmationTokenFacts {
  /** The VALIDATED ConfirmationToken id — the only value callers may confirm with. */
  id: string;
  methodType: string;
  cardFunding: string | null;
  cardBrand: string | null;
  last4: string | null;
  bankName: string | null;
  /**
   * What the BROWSER declared about saving this method, read back off Stripe.
   *
   * The token is minted by stripe.createConfirmationToken({ elements }), which
   * stamps the Elements group's setupFutureUsage onto it, and Stripe then
   * REQUIRES the PaymentIntent this token is confirmed against to carry the
   * same value. So this is not a preference we may consult or ignore — it is a
   * fact about the token that the intent has to be built to match.
   *
   * 'off_session' | 'on_session' | null, passed through verbatim.
   */
  setupFutureUsage: string | null;
}

async function readConfirmationToken(
  stripeKey: string,
  confirmationTokenId: unknown,
): Promise<{ error: Response } | ConfirmationTokenFacts> {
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
    // Off the token itself, not off payment_method_preview — this is a property
    // of the token, not of the method it previews.
    setupFutureUsage: typeof (r.body as any)?.setup_future_usage === "string"
      ? (r.body as any).setup_future_usage
      : null,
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
  payer: { residentName: string; residentId: string | null },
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
  form.set("description", `Invoice payer — ${payer.residentName}`);
  form.set("metadata[llc_id]", llcCode);
  if (payer.residentId) form.set("metadata[resident_id]", String(payer.residentId));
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

// ── Autopay: enrollment plumbing ─────────────────────────────────────────────
// EVERYTHING BELOW SAVES A METHOD AND RECORDS A CONSENT. Nothing below charges.
// If you are here to add an off-session confirm, you are in PR2's file, not
// this one.

/** The autopay actions, dispatched BEFORE loadContext — they resolve an enroll token, not a pay token. */
const ENROLL_ACTIONS = new Set(["enroll_quote", "enroll_only", "enroll_finalize"]);

/**
 * What the payer asked for on the pay page. Absent or malformed => no
 * enrollment, and the PAYMENT IS UNAFFECTED — see recordAutopayEnrollment for
 * why enrollment never fails a payment.
 */
interface AutopayRequest {
  day: number;
  /** The wording the browser says it displayed. Never stored — see below. */
  clientConsent: string;
}

function resolveAutopayRequest(body: any): AutopayRequest | null {
  if (body?.save_for_autopay !== true) return null;
  const day = parseChargeDay(body?.charge_day_of_month);
  if (day === null) return null;
  // A tick with no wording behind it is not consent. The string itself is
  // discarded — buildConsentText composes what gets STORED — but its presence
  // is the browser's assertion that an authorization line was on screen.
  const clientConsent = typeof body?.consent_text === "string" ? body.consent_text.trim() : "";
  if (!clientConsent) return null;
  return { day, clientConsent };
}

/** Retrieve the saved PaymentMethod so the stored facts come from the method, not from a stale preview. */
async function readPaymentMethod(stripeKey: string, paymentMethodId: unknown) {
  if (!isStripeId(paymentMethodId)) return null;
  const r = await stripeGet(stripeKey, `payment_methods/${encodeURIComponent(paymentMethodId)}`);
  if (!r.ok || !(r.body as any)?.id) return null;
  return r.body as Record<string, any>;
}

interface EnrollmentOutcome {
  status: "active" | "paused";
  note: string | null;
  /** Payer-facing explanation when the enrollment is not yet live. */
  message: string | null;
}

/**
 * Is the method behind this PaymentIntent chargeable off-session yet?
 *
 * A PaymentIntent that reached `succeeded` or `processing` cleared whatever the
 * method needed to clear — for ACH that specifically means the bank account was
 * VERIFIED, because Stripe will not put an unverified account into `processing`,
 * it puts it into `requires_action` with microdeposits. So the intent's own
 * status is the verification answer, and we never have to ask separately.
 */
function autopayOutcomeFromPaymentIntent(intent: Record<string, any>): EnrollmentOutcome | null {
  const status = String(intent?.status ?? "");
  if (status === "succeeded" || status === "processing") {
    return { status: "active", note: null, message: null };
  }
  if (status === "requires_action" || status === "requires_confirmation") {
    return pendingOutcome(intent?.next_action?.type);
  }
  // requires_payment_method / canceled: nothing was saved worth enrolling.
  return null;
}

/** Same question for a SetupIntent. `processing` is NOT yet usable here — a setup is only done when it says succeeded. */
function autopayOutcomeFromSetupIntent(si: Record<string, any>): EnrollmentOutcome | null {
  const status = String(si?.status ?? "");
  if (status === "succeeded") return { status: "active", note: null, message: null };
  if (status === "processing" || status === "requires_action" || status === "requires_confirmation") {
    return pendingOutcome(si?.next_action?.type);
  }
  return null;
}

/**
 * A 'paused' enrollment is a real enrollment: the authorization is recorded and
 * the method is attached, but PR2 must not charge it. The note says what is
 * outstanding so a human reading the row can act on it.
 */
function pendingOutcome(nextActionType: unknown): EnrollmentOutcome {
  if (String(nextActionType ?? "") === "verify_with_microdeposits") {
    return { status: "paused", note: ACH_PENDING_VERIFICATION_NOTE, message: ACH_PENDING_VERIFICATION_MESSAGE };
  }
  return {
    status: "paused",
    note: "Enrollment is awaiting a confirmation step the payer had not finished when the record was written.",
    message: "We saved your payment method, but automatic payments won't start until the last verification step is complete.",
  };
}

/** What the page is told about the enrollment. Deliberately separate from the payment result. */
interface AutopayResult {
  enrolled: boolean;
  status: "active" | "paused" | null;
  /** Why nothing was enrolled, or what is still outstanding. Always safe to show a payer. */
  message: string | null;
  charge_day_of_month: number | null;
  method_label: string | null;
}

const noAutopay = (message: string | null = null): AutopayResult =>
  ({ enrolled: false, status: null, message, charge_day_of_month: null, method_label: null });

/**
 * Write the enrollment row.
 *
 * ── ENROLLMENT NEVER FAILS A PAYMENT ────────────────────────────────────────
 * Every failure here returns a soft AutopayResult, never an error response. The
 * family's money has already moved by the time this runs on the pay path; a
 * failure to record a FUTURE convenience must not turn a completed payment into
 * an error screen, and must never be retried by re-charging. The worst case is
 * a payer who thinks they enrolled and did not — which the returned message
 * says out loud, rather than hiding.
 *
 * ── THE CONSENT STORED IS THE SERVER'S OWN ──────────────────────────────────
 * consent_text is composed here from (biller, day). The browser's copy is not
 * stored: a record of authorization that the authorized party can write is not
 * a record of anything. Because the page displays the string this same function
 * composes (via the autopay_consent action), the two are the same words.
 */
async function recordAutopayEnrollment(
  supabase: ReturnType<typeof createClient>,
  args: {
    residentId: string | null;
    llcCode: string;
    /**
     * The payer binding. Both halves, always. The profile is WHICH payer, and
     * it is the half that decides what this authorization may ever be charged
     * for; the alias must be the one that profile carries, which is what
     * upsert_resident_autopay's payer_alias_mismatch check proves. Neither half
     * is a test of payer TYPE — every payer type may enroll.
     *
     * Typed nullable because two of the four call sites read them off an
     * invoice that may not carry them; the guard below is what turns "may be
     * missing" into "never written".
     */
    payerAliasId: string | null;
    billingProfileId: string | null;
    billerName: string;
    customerId: string | null;
    paymentMethodId: unknown;
    stripeKey: string;
    day: number;
    outcome: EnrollmentOutcome;
  },
): Promise<AutopayResult> {
  if (!args.residentId) {
    return noAutopay("We couldn't set up automatic payments for this invoice because it isn't linked to a resident. Please contact the billing office.");
  }
  // No payer, no enrollment. An autopay row that names a resident but not a
  // payer is the exact ambiguity PR3a exists to remove, and the charge job that
  // is coming (PR3b) would have to resolve it by guessing. upsert_resident_autopay
  // refuses this too — this check is here so the payer gets a sentence they can
  // act on instead of a generic write failure.
  if (!args.payerAliasId || !args.billingProfileId) {
    return noAutopay("We couldn't set up automatic payments because this invoice isn't linked to a billing profile we can charge. Please contact the billing office.");
  }
  if (!args.customerId) {
    return noAutopay("We couldn't set up automatic payments because there's no billing email on file. Please contact the billing office.");
  }

  const pm = await readPaymentMethod(args.stripeKey, args.paymentMethodId);
  if (!pm) {
    return noAutopay("Your payment went through, but we couldn't save the method for automatic payments. Please contact the billing office to set that up.");
  }
  const facts = describeStripeMethod(pm);
  if (!facts) {
    return noAutopay("Automatic payments aren't available for that payment method. Please contact the billing office.");
  }

  const { data, error } = await supabase.rpc("upsert_resident_autopay", {
    p_resident_id: args.residentId,
    p_llc_id: args.llcCode,
    p_payer_alias_id: args.payerAliasId,
    p_billing_profile_id: args.billingProfileId,
    p_stripe_customer_id: args.customerId,
    p_stripe_payment_method_id: String(pm.id),
    p_method_kind: facts.method_kind,
    p_charge_day_of_month: args.day,
    p_status: args.outcome.status,
    p_card_funding: facts.card_funding,
    p_method_last4: facts.method_last4,
    p_method_brand: facts.method_brand,
    p_status_note: args.outcome.note,
    p_consent_text: buildConsentText(args.billerName, args.day),
    // NULL on purpose. Both hosted pages are anonymous — the payer enrolled
    // themselves and there is no CRM user to name. Stamping a staff id here
    // because staff sent the link would falsify who gave the authorization.
    p_enrolled_by: null,
  });

  if (error || (data as any)?.error) {
    console.error(`[pay-portal] autopay enrollment write failed: ${error?.message ?? (data as any)?.error}`);
    return noAutopay("Your payment went through, but we couldn't finish setting up automatic payments. Please contact the billing office.");
  }

  return {
    enrolled: true,
    status: args.outcome.status,
    message: args.outcome.message,
    charge_day_of_month: args.day,
    method_label: autopayMethodLabel(facts),
  };
}

// ── Enroll-token context ─────────────────────────────────────────────────────
// The /enroll/<token> counterpart of loadContext. It cannot reuse loadContext:
// that one resolves through an INVOICE and its whole notion of validity is
// "money is still owed", which is precisely the condition an enrollment-only
// page does not have. Everything else about the posture is identical — the
// token is the only identity, the client names no resident, and the LLC, the
// Stripe keys and the pilot flag are all proven server-side on every request.

interface EnrollContext {
  link: Record<string, any>;
  residentId: string;
  /**
   * WHO is paying. A resident is not a payer, and until PR3a these two fields
   * did not exist: an enrollment link named a resident and an LLC and nothing
   * about whose money it was. 23% of residents with an open balance owe a
   * private-pay invoice AND a program/insurer invoice at the same moment, so
   * "the resident's saved card" was an instruction that could resolve to
   * charging a family for a balance MasterCare owes.
   *
   * Both are non-null by the time this type exists — loadEnrollContext refuses
   * a token missing either, rather than typing them optional and leaving every
   * downstream use to remember the check.
   */
  payerAliasId: string;
  billingProfileId: string;
  llcCode: string;
  stripeKey: string;
  publishableKey: string;
  billerName: string;
  residentName: string;
}

type EnrollCtx = { ok: true; ctx: EnrollContext } | { ok: false; response: Response };

async function loadEnrollContext(
  supabase: ReturnType<typeof createClient>,
  token: unknown,
): Promise<EnrollCtx> {
  const fail = (error: string, message: string, status = 404) =>
    ({ ok: false as const, response: json({ ok: false, error, message }, status) });

  if (!isToken(token)) return fail("invalid_link", "This enrollment link isn't valid. Please use the link the facility sent you.");

  const { data: link, error: linkErr } = await supabase
    .from("autopay_enroll_link")
    .select("id, token, resident_id, llc_id, status, expires_at, payer_alias_id, billing_profile_id")
    .eq("token", token)
    .maybeSingle();
  if (linkErr) return fail("lookup_failed", "We couldn't open this enrollment link. Please try again.", 500);
  if (!link) return fail("invalid_link", "This enrollment link isn't valid. Please use the link the facility sent you.");
  if (link.status === "revoked") {
    return fail("link_revoked", "This enrollment link has been cancelled. Please contact the billing office.", 410);
  }
  // Unlike a pay link there is no debt to bound the lifetime, so this one really
  // does expire — an immortal link that attaches payment methods to a resident
  // is a standing invitation.
  if (link.expires_at && new Date(String(link.expires_at)).getTime() <= Date.now()) {
    return fail("link_expired", "This enrollment link has expired. Please contact the billing office for a new one.", 410);
  }

  // ── The payer binding, refused rather than defaulted ──────────────────────
  // Every link minted before PR3a is unbound, and the migration revoked all of
  // them — so in practice this branch catches a link minted by something that
  // bypassed mint_autopay_enroll_link. Either way the answer is the same: an
  // unbound link cannot say whose balance it authorizes, and the one thing not
  // to do with that is guess. Refusing costs a family one phone call; guessing
  // costs them a debit for somebody else's bill.
  const payerAliasId = link.payer_alias_id ? String(link.payer_alias_id) : "";
  const billingProfileId = link.billing_profile_id ? String(link.billing_profile_id) : "";
  if (!payerAliasId || !billingProfileId) {
    return fail("link_unbound", "This enrollment link is out of date — please have the office send a new one.", 410);
  }

  const llcCode = String(link.llc_id ?? "");
  const { data: llc } = await supabase
    .from("llc")
    .select("llc_id, name, dba_name, hosted_checkout_enabled")
    .eq("llc_id", llcCode)
    .maybeSingle();
  if (!llc?.hosted_checkout_enabled) {
    // Same kill switch as the pay page, on purpose: an LLC that is not live on
    // hosted checkout must not be collecting saved methods either.
    return fail("hosted_checkout_disabled", "Automatic payments aren't available for this facility. Please contact the billing office.", 403);
  }

  const stripeKey = resolveStripeKey(llcCode);
  const publishableKey = resolveStripePublishableKey(llcCode);
  if (!stripeKey || !publishableKey) {
    return fail("stripe_unavailable", "Automatic payments aren't available right now. Please contact the billing office.", 503);
  }

  const { data: resident } = await supabase
    .from("resident")
    .select("id, first_name, last_name")
    .eq("id", link.resident_id)
    .maybeSingle();
  if (!resident?.id) return fail("invalid_link", "This enrollment link isn't valid. Please contact the billing office.");

  return {
    ok: true,
    ctx: {
      link,
      residentId: String(resident.id),
      payerAliasId,
      billingProfileId,
      llcCode,
      stripeKey,
      publishableKey,
      billerName: String(llc.dba_name ?? "").trim() || String(llc.name ?? "").trim(),
      // Same privacy rule as the pay page: first initial + last name, nothing more.
      residentName: residentLabel(resident.first_name, resident.last_name),
    },
  };
}

/**
 * The billing email of the payer this enrollment is actually FOR.
 *
 * ── WHAT THIS REPLACED, AND WHY IT WAS WRONG ────────────────────────────────
 * The previous version took a residentId and scanned every active billing
 * profile on that resident, newest first, returning the first address it found —
 * then fell back to the resident's responsible party. On a resident with one
 * profile that is the right answer by accident. On a resident with two it is a
 * coin flip, and the coin is weighted: for 51 of 127 residents the newest active
 * profile is a GOVERNMENT or INSURER profile, so the Stripe Customer that a
 * family's saved card was being attached to was built around a program's
 * billing inbox. Receipts, Stripe's own emails, and any dispute correspondence
 * all follow the Customer's email.
 *
 * There is exactly one profile whose email means anything here: the one the
 * enrollment link is bound to. So this takes a billingProfileId, not a
 * residentId, and the type change is deliberate — it makes the old call shape
 * impossible to write rather than merely discouraged.
 *
 * ── AND IT DOES NOT FALL BACK ───────────────────────────────────────────────
 * No sweep to a sibling profile, no responsible_party_email. Both fallbacks are
 * the same bug wearing a different hat: they answer "some address connected to
 * this resident", which is not the question. If the bound profile has no email,
 * that is a missing field for staff to fill in, and saying so is more useful
 * than silently enrolling the payer under somebody else's address.
 *
 * Blank and whitespace-only are treated as absent, matching
 * findOrCreateCustomer (which trims before deciding) and
 * mint_autopay_enroll_link's identical check — otherwise a link would mint and
 * then dead-end here.
 */
async function resolveBoundProfileEmail(
  supabase: ReturnType<typeof createClient>,
  billingProfileId: string,
): Promise<string | null> {
  const { data: profile } = await supabase
    .from("billing_profile")
    .select("billing_contact_email, payer_email")
    .eq("id", billingProfileId)
    .maybeSingle();

  const contact = String((profile as any)?.billing_contact_email ?? "").trim();
  if (contact) return contact;
  const payer = String((profile as any)?.payer_email ?? "").trim();
  return payer || null;
}

/**
 * The biller's name for a token of EITHER kind, for the consent action alone.
 *
 * This returns a display name and nothing else — no invoice, no amount, no
 * Stripe key — so it is not a shortcut around loadContext, which stays the only
 * path to anything that can move money.
 */
async function resolveBillerName(
  supabase: ReturnType<typeof createClient>,
  token: unknown,
): Promise<string | null> {
  if (!isToken(token)) return null;

  const { data: payLink } = await supabase
    .from("invoice_pay_link")
    .select("invoice_id, status")
    .eq("token", token)
    .maybeSingle();

  let llcCode: string | null = null;
  if (payLink && payLink.status !== "revoked") {
    const { data: invoice } = await supabase
      .from("accounting_invoice").select("llc_id").eq("id", payLink.invoice_id).maybeSingle();
    llcCode = invoice?.llc_id ? String(invoice.llc_id) : null;
  }
  if (!llcCode) {
    const { data: enrollLink } = await supabase
      .from("autopay_enroll_link")
      .select("llc_id, status")
      .eq("token", token)
      .maybeSingle();
    if (enrollLink && enrollLink.status !== "revoked") llcCode = String(enrollLink.llc_id ?? "") || null;
  }
  if (!llcCode) return null;

  const { data: llc } = await supabase
    .from("llc").select("name, dba_name, hosted_checkout_enabled").eq("llc_id", llcCode).maybeSingle();
  if (!llc?.hosted_checkout_enabled) return null;
  return String(llc.dba_name ?? "").trim() || String(llc.name ?? "").trim() || null;
}

// ── Handler ──────────────────────────────────────────────────────────────────

// ── client_error ─────────────────────────────────────────────────────────────
// TELEMETRY, NOT LOGIC. The pay page calls this whenever it shows the payer an
// error — including the ones Stripe Elements raises in the browser that never
// reach this function otherwise. It writes one pay_portal_client_error row and
// nothing else: it never throws, always answers 200 {ok:true}, and cannot touch
// whether a payment succeeds. See the migration for what the table may hold
// (no payer identity, ever).
const CLIENT_ERROR_STAGES = new Set(["load", "quote", "prepare", "confirm", "stripe_elements", "next_action", "receipt", "render"]);
const CLIENT_ERROR_MAX_PER_MINUTE = 10;
// Crude per-isolate throttle keyed by the raw token string, so a broken render
// loop cannot flood the table. Backed by a DB count for resolvable tokens.
const clientErrorBuckets = new Map<string, { at: number; n: number }>();

async function handleClientError(supabase: ReturnType<typeof createClient>, body: any, req: Request): Promise<Response> {
  try {
    const clip = (v: unknown, max: number): string | null => {
      if (v === null || v === undefined) return null;
      const s = String(v);
      return s.length > max ? s.slice(0, max) : s;
    };
    const rawToken = typeof body?.token === "string" ? body.token : "";
    const key = rawToken || "no-token";
    const now = Date.now();
    const bucket = clientErrorBuckets.get(key);
    if (bucket && now - bucket.at < 60_000) {
      if (bucket.n >= CLIENT_ERROR_MAX_PER_MINUTE) return json({ ok: true });
      bucket.n += 1;
    } else {
      clientErrorBuckets.set(key, { at: now, n: 1 });
      if (clientErrorBuckets.size > 5000) clientErrorBuckets.clear();
    }

    const row: Record<string, unknown> = {
      token_id: null,
      invoice_id: null,
      resident_id: null,
      llc_id: null,
      payable_type: ["invoice", "pni"].includes(body?.payable_type) ? body.payable_type : null,
      stage: CLIENT_ERROR_STAGES.has(body?.stage) ? body.stage : "unknown",
      message: clip(body?.message, 500) || "(empty)",
      error_code: clip(body?.error_code, 200),
      user_agent: clip(body?.user_agent ?? req.headers.get("user-agent"), 300),
    };

    // Resolve the token if it can be resolved. Best effort — an unresolvable
    // token is recorded with nulls, because an invalid link is itself a failure.
    if (isToken(rawToken)) {
      const { data: link } = await supabase
        .from("invoice_pay_link").select("id, invoice_id").eq("token", rawToken).maybeSingle();
      if (link) {
        row.token_id = link.id; row.invoice_id = link.invoice_id; row.payable_type = "invoice";
        const { data: inv } = await supabase
          .from("accounting_invoice").select("llc_id, resident_id").eq("id", link.invoice_id).maybeSingle();
        if (inv) { row.llc_id = inv.llc_id ?? null; row.resident_id = inv.resident_id ?? null; }
      } else {
        const { data: pni } = await supabase
          .from("pni_pay_link").select("id, resident_id, llc_id").eq("token", rawToken).maybeSingle();
        if (pni) { row.token_id = pni.id; row.resident_id = pni.resident_id; row.llc_id = pni.llc_id; row.payable_type = "pni"; }
      }
      if (row.token_id) {
        const { count } = await supabase
          .from("pay_portal_client_error").select("id", { count: "exact", head: true })
          .eq("token_id", row.token_id).gte("created_at", new Date(now - 60_000).toISOString());
        if ((count ?? 0) >= CLIENT_ERROR_MAX_PER_MINUTE) return json({ ok: true });
      }
    }

    const { error } = await supabase.from("pay_portal_client_error").insert(row);
    if (error) console.error("[pay-portal] client_error insert failed:", error.message);
  } catch (err) {
    console.error("[pay-portal] client_error failed:", (err as Error)?.message ?? err);
  }
  return json({ ok: true });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceKey) return json({ ok: false, error: "server_misconfigured" }, 500);
  const supabase = createClient(supabaseUrl, serviceKey);

  let body: any;
  try { body = await req.json(); } catch { return json({ ok: false, error: "bad_json" }, 400); }

  const action = String(body?.action ?? "");

  // ── client_error ──────────────────────────────────────────────────────────
  // Dispatched FIRST, before any token loading: it must record a report even
  // when the token is invalid, and it must never be able to fail the caller.
  if (action === "client_error") {
    return await handleClientError(supabase, body, req);
  }

  // ── autopay_consent ───────────────────────────────────────────────────────
  // The authorization sentence for a given day, composed HERE so the words the
  // payer reads and the words stored on the enrollment row are the same string
  // from the same function. Works for a pay token or an enroll token; returns a
  // display name and a sentence, and touches nothing that can move money.
  if (action === "autopay_consent") {
    const day = parseChargeDay(body?.charge_day_of_month);
    if (day === null) {
      return json({ ok: false, error: "invalid_charge_day", message: `Pick a day between ${MIN_CHARGE_DAY} and ${MAX_CHARGE_DAY}.` }, 400);
    }
    const billerName = await resolveBillerName(supabase, body?.token);
    if (!billerName) return json({ ok: false, error: "invalid_link", message: "This link isn't valid." }, 404);
    return json({ ok: true, charge_day_of_month: day, consent_text: buildConsentText(billerName, day) });
  }

  // ── Enroll-token actions ──────────────────────────────────────────────────
  // Dispatched BEFORE loadContext: these tokens resolve through
  // autopay_enroll_link, not through an invoice, and there is no balance to
  // check because there is no invoice to owe one.
  if (ENROLL_ACTIONS.has(action)) {
    return await handleEnrollAction(supabase, action, body);
  }

  // ── PNI-token actions ─────────────────────────────────────────────────────
  // Also dispatched BEFORE loadContext, and for the same reason: these tokens
  // resolve through pni_pay_link against a running personal-needs balance, not
  // through an invoice. Distinct action names keep the two rails from ever
  // reaching each other's code. See handlePniAction.
  if (PNI_ACTIONS.has(action)) {
    return await handlePniAction(supabase, action, body);
  }

  const resolved = await loadContext(supabase, body?.token);
  if (!resolved.ok) return resolved.response;
  const ctx = resolved.ctx;

  // ── quote ─────────────────────────────────────────────────────────────────
  // Screen 1. Everything the family sees BEFORE they type a payment method,
  // including the fee POLICY (the exact fee is unknowable until we know whether
  // the card is credit — which is why this is a two-step flow at all).
  if (action === "quote") {
    // DISPLAY ONLY. balance_cents below is untouched by this — it stays the
    // accounting truth, and resolveAmount still validates against it.
    const pendingCents = await readPendingCents(supabase, String(ctx.invoice.id));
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
      // ── The pending line ────────────────────────────────────────────────
      // pending_cents is money the payer has already sent that has not settled;
      // remaining_cents is what the page suggests they pay NOW so they do not
      // pay the same money twice. Both are presentation figures derived from
      // balance_cents — neither replaces it, and the server's cap is still the
      // balance (see resolveAmount), because a bounced ACH puts the whole
      // balance back on the table and we must not refuse a payer trying to
      // settle it.
      pending_cents: pendingCents,
      remaining_cents: Math.max(0, ctx.balanceCents - pendingCents),
      min_payment_cents: MIN_PAYMENT_CENTS,
      // ── What is owed on the ACCOUNT ──────────────────────────────────────
      // The invoice on the link is one of these. account_balance_cents is the
      // lot, scoped to this resident AND this payer alias and never wider, and
      // it is also the server's cap — max_payment_cents carries the same figure
      // under the name the page's amount field validates against, so the page
      // and the server refuse the same numbers.
      account_balance_cents: ctx.account.totalCents,
      account_invoice_count: ctx.account.invoiceCount,
      max_payment_cents: Math.max(ctx.balanceCents, ctx.account.totalCents),
      // Every open invoice, oldest first — what "Choose which invoices to pay"
      // lists, and the ONLY set an `allocations` request may name.
      account_invoices: accountInvoicesJson(ctx.account),
      // Said BEFORE they pay, and composed here so the sentence the payer reads
      // and the behaviour the database performs cannot drift apart. Null when
      // this invoice is the whole account and there is nothing extra to explain.
      cascade_note: ctx.account.totalCents > ctx.balanceCents
        ? `Anything above ${dollars(ctx.balanceCents)} is applied to your oldest unpaid invoices.`
        : null,
      due_date: ctx.invoice.due_date ?? null,
      currency: "usd",
      fee_policy_text: FEE_POLICY_TEXT,
      publishable_key: ctx.publishableKey,
      // Autopay is offered whenever this invoice carries a payer binding to
      // attach the authorization to. Not a payer class test — every payer type
      // may enroll. See PayContext.autopayEligible.
      //
      // Both keys carry the same verdict on purpose. autopay_eligible is the
      // name the front end reads; autopay_available is the older key, kept so a
      // cached or stale bundle of PayPage.jsx moves with the server instead of
      // deciding for itself. Two keys with one source cannot disagree.
      autopay_eligible: ctx.autopayEligible,
      autopay_available: ctx.autopayEligible,
      autopay_min_day: MIN_CHARGE_DAY,
      autopay_max_day: MAX_CHARGE_DAY,
    });
  }

  // ── prepare ───────────────────────────────────────────────────────────────
  // Screen 2. The family has entered a payment method, so the funding type is
  // finally knowable. Compute and RETURN the fee — and charge nothing. The
  // family confirms (or switches method) after seeing this.
  if (action === "prepare") {
    const request = resolvePaymentRequest(ctx, body);
    if ("error" in request) return request.error;

    const method = await readConfirmationToken(ctx.stripeKey, body?.confirmation_token_id);
    if ("error" in method) return method.error;

    // A chosen selection is put to the database before the review screen, not
    // only before the charge: a balance that moved since `quote` should surface
    // here, where the payer can still change it, rather than at confirm time.
    if (request.mode === "chosen") {
      const rejected = await dryRunSelection(supabase, request.allocation, request.cents, method.methodType);
      if (rejected) return rejected.error;
    }

    const fee = computeFee(request.cents, method.methodType, method.cardFunding);
    return json({
      ok: true,
      care_amount_cents: request.cents,
      // Which invoices this amount covers — named on the LAST screen before the
      // charge, not only afterwards on the receipt.
      allocation_mode: request.mode,
      applied_invoices: allocationJson(request.allocation),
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
    const request = resolvePaymentRequest(ctx, body);
    if ("error" in request) return request.error;
    // The charge, in cents — one figure whichever mode produced it, so every
    // line below this reads exactly as it did before the two modes existed.
    const amount = { cents: request.cents };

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

    // ── THE SELECTION, PUT TO THE DATABASE BEFORE STRIPE ──────────────────
    // A chosen allocation is validated by `record_portal_payment(p_dry_run =>
    // true)` against live balances BEFORE the charge, so a selection the
    // writing call would refuse never becomes money we then have to refund.
    if (request.mode === "chosen") {
      const rejected = await dryRunSelection(supabase, request.allocation, amount.cents, method.methodType);
      if (rejected) { await release(); return rejected.error; }
    }

    // ── WHERE THIS MONEY LANDS — CARRIED, NEVER PERFORMED ─────────────────
    // Nothing here writes a payment row or splits anything. In CHOSEN mode this
    // list is the instruction stripe-webhook hands to `record_portal_payment`
    // once the money settles; in SIMPLE mode it is a prediction of what the
    // database's own cascade will do, carried only so a receipt requested
    // before an ACH debit clears can still name the invoices. One place decides
    // where money lands, and it is the database.
    const allocation = request.allocation;

    // Optional and strictly secondary to the payment. A malformed autopay
    // request is silently no autopay — it never blocks the charge the family
    // came here to make.
    const autopayRequest = resolveAutopayRequest(body);

    const payerEmail = await resolvePayerEmail(supabase, ctx.invoice);
    const customerId = await findOrCreateCustomer(supabase, ctx.stripeKey, ctx.llcCode, payerEmail, {
      residentName: ctx.residentName,
      residentId: ctx.invoice.resident_id ? String(ctx.invoice.resident_id) : null,
    });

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
    // The allowed-method list must MIRROR the Elements group that minted the
    // ConfirmationToken — BOTH types, in the order PayPage.jsx declares them.
    //
    // The real rule: stripe.createConfirmationToken({ elements }) stamps the
    // Elements group's CURRENT `paymentMethodTypes` onto the token, and Stripe
    // then requires any PaymentIntent confirmed against that token to declare
    // the SAME list. This is NOT limited to stripe.confirmPayment({ elements });
    // it applies to any ConfirmationToken minted with { elements }, which is
    // exactly what PayPage.jsx does. PayPage.jsx mounts
    // ['card', 'us_bank_account'], so narrowing to the single selected type
    // here is rejected before the charge is ever attempted:
    //
    //   payment_intents.create 400 invalid_request_error — "The provided
    //   payment_method_types ([\"us_bank_account\"]) does not match the expected
    //   payment_method_types ([\"card\", \"us_bank_account\"])."
    //
    // That is the Aug 27 2026 incident: EVERY ACH payment on EVERY LLC failed
    // this way (LLC-0001 and LLC-0012 in the logs). Card was unaffected.
    //
    // PR #661 widened this correctly and was reverted for the WRONG reason —
    // the ACH failures that followed it were the separate setup_future_usage
    // mismatch, fixed in PR #687. Do not narrow this again.
    //
    // The fix belongs HERE, not in PayPage.jsx: the method type is unknown at
    // mount time, and narrowing the Elements group would remove the family's
    // ability to choose how they pay.
    form.set("payment_method_types[0]", "card");
    form.set("payment_method_types[1]", "us_bank_account");
    form.set("return_url", `${PORTAL_BASE}/pay/${ctx.link.token}`);
    const alsoCovers = Math.max(0, allocation.length - 1);
    form.set(
      "description",
      `Invoice ${ctx.invoice.number ?? ctx.invoice.id} — ${ctx.residentName}`
        + (alsoCovers > 0 ? ` (+${alsoCovers} more invoice${alsoCovers === 1 ? "" : "s"})` : ""),
    );
    if (customerId) form.set("customer", customerId);

    // ── THE SAVE ──────────────────────────────────────────────────────────
    // setup_future_usage='off_session' is what makes this method reusable
    // WITHOUT the payer present — it attaches the method to the Customer and,
    // for a bank debit, records the recurring mandate. Without it the method is
    // charged once and gone, and PR2 would have nothing to charge.
    //
    // ── THE INTENT FOLLOWS THE TOKEN, NEVER OUR OWN FLAG ──────────────────
    // Stripe requires the PaymentIntent's setup_future_usage to MATCH the one
    // the ConfirmationToken was minted with, and the token was minted in the
    // browser off the Elements group (PayPage.jsx keeps that in step with the
    // autopay tick). A token is immutable, so the intent is the only side that
    // can be made to agree — which means this value is READ, not decided.
    //
    // Deciding it from `savingForAutopay` instead is what produced the Aug 2026
    // ACH failures. That flag is false when there is no billing email, so a
    // family who ticked autopay minted an off_session token and then got an
    // intent without it — Stripe 402'd a payment that should have gone through
    // and simply skipped the enrollment. Card tolerated the mismatch; a bank
    // debit did not.
    const tokenSavesMethod = method.setupFutureUsage === "off_session";
    if (tokenSavesMethod) form.set("setup_future_usage", "off_session");

    // ── THE ENROLLMENT — a strictly narrower question ─────────────────────
    // Three things must ALL hold, and the payment is unaffected by any of them:
    //   the payer asked (a day + wording behind the tick),
    //   there is a Customer to attach the method to (no billing email, no
    //     Customer — see findOrCreateCustomer),
    //   and the token actually carries off_session, so the method really is
    //     being saved rather than charged once and discarded.
    // The third is what stops a hand-rolled request with save_for_autopay=true
    // over a plain token from recording an enrollment against a PaymentMethod
    // that was never attached to anybody and can never be charged again.
    //   and THIS INVOICE CARRIES A PAYER BINDING — resident, billing profile
    //     and the alias that profile carries. A ticked box on an invoice with
    //     nothing to bind to is refused here even though the browser sent it,
    //     because the checkbox being hidden in PayPage.jsx is a UI courtesy and
    //     this is the actual rule. Note what this is NOT: it is not a test of
    //     WHO the payer is. Every payer type enrolls.
    const savingForAutopay = Boolean(
      autopayRequest && customerId && tokenSavesMethod && ctx.autopayEligible,
    );
    if (savingForAutopay) {
      form.set("metadata[autopay_day]", String(autopayRequest!.day));
      // Persisted onto the intent for the same reason the enroll path does it:
      // autopay_finalize re-reads the intent from Stripe, and a saved method in
      // Stripe should be traceable to a payer without a database round trip.
      form.set("metadata[payer_alias_id]", String(ctx.invoice.payer_alias_id ?? ""));
      form.set("metadata[billing_profile_id]", String(ctx.invoice.billing_profile_id ?? ""));
    }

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

    // ── The allocation rides on the intent ────────────────────────────────
    // stripe-webhook needs the CHOSEN list to post it, and a receipt requested
    // before an ACH debit settles has no payment rows to read yet. Both get it
    // from here, which is where this codebase already carries the care/fee
    // split. Chunked across numbered keys rather than truncated: Stripe caps a
    // metadata VALUE at 500 characters, and a half-written allocation is not
    // something the webhook may act on.
    //
    // alloc_mode is what the webhook branches on. 'cascade' means "post the one
    // row and let the database's trigger do the rest" — the pre-existing path,
    // and what every legacy Payment Link gets by carrying no such key at all.
    form.set(`metadata[${ALLOCATION_MODE_KEY}]`, request.mode);
    form.set("metadata[account_balance_cents]", String(ctx.account.totalCents));
    encodeAllocation(allocation).forEach((chunk, i) => {
      form.set(`metadata[${ALLOCATION_KEY_PREFIX}${i}]`, chunk);
    });

    // Idempotency-Key: a retried POST (double tap, flaky network) returns the
    // SAME PaymentIntent instead of charging twice. Keyed on token +
    // confirmation token + amount, so a genuine second payment on the same link
    // — a family paying twice toward one balance — uses a different key and is
    // allowed through.
    // The autopay flag is part of the key because it changes what the intent
    // IS (a saved method vs a one-off charge). Without it, a second submission
    // that added the tick would silently reuse the first intent and save
    // nothing. It is deterministic per payload, so genuine retries still
    // collapse onto one charge.
    //
    // The key stays correct now that the intent's setup_future_usage follows
    // the TOKEN rather than this flag, because the confirmation token id is
    // already part of the key and a token's setup_future_usage is fixed at mint
    // time. Two requests sharing a key therefore share a token, and so
    // necessarily agree on the intent's setup_future_usage — the key cannot
    // collapse two requests that would build different intents. The flag now
    // separates only "an enrollment was also recorded", which is a real
    // difference in what the request did and worth keeping distinct.
    // The allocation is part of the key because it changes what the payment
    // DOES: $1,500 across invoices A+B and $1,500 across A+C are different
    // instructions to record_portal_payment, and collapsing them onto one
    // intent would credit the wrong invoice. It is a deterministic digest of
    // the selection, so identical selections still collapse onto one charge —
    // which is the double-tap case the key exists for.
    const idemKey = `pay:${ctx.link.token}:${method.id}:${fee.total_cents}:${allocationFingerprint(allocation)}${savingForAutopay ? ":ap" : ""}`;
    const pi = await stripePost(ctx.stripeKey, "payment_intents", form, idemKey);
    const intent = (pi.body as any) ?? {};

    if (!pi.ok) {
      await release();
      const err = intent?.error ?? {};
      logStripeFailure("payment_intents.create", ctx.llcCode, method.methodType, pi.status, err);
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
        allocation_mode: request.mode,
        applied_invoices: allocationJson(allocation),
        fee_cents: fee.fee_cents,
        fee_kind: fee.fee_kind,
        total_cents: fee.total_cents,
        // The enrollment is NOT written here. Whether the saved method is
        // usable depends on how the step the payer is about to take turns out,
        // and Stripe is the only one who knows that. The page finishes the
        // action and then calls autopay_finalize, which asks Stripe.
        autopay_pending: savingForAutopay,
      });
    }

    // succeeded (card) or processing (ACH — money has NOT settled yet, and no
    // payment row exists until stripe-webhook sees payment_intent.succeeded).
    const accepted = status === "succeeded" || status === "processing";
    if (!accepted) {
      await release();
      return json({ ok: false, error: "payment_not_completed", status, message: "That payment didn't go through. Please try again or use another payment method." }, 402);
    }

    // ── The pending record, for DISPLAY ──────────────────────────────────
    // 'processing' only. A 'succeeded' card payment needs no pending line: the
    // webhook posts it immediately and the balance moves on its own.
    //
    // This writes NO accounting row and moves NO balance — see
    // recordPendingPayment, and note it cannot throw.
    //
    // The pending figure is THIS INVOICE'S share of the payment, not the whole
    // charge: a chosen allocation may put most of it on other invoices, or none
    // of it here at all, and recording the full amount would tell the next
    // visitor this invoice was covered when it was not.
    const pendingHere = allocation.find((row) => row.invoiceId === String(ctx.invoice.id))?.amountCents ?? 0;
    if (status === "processing" && intent?.id && pendingHere > 0) {
      await recordPendingPayment(supabase, {
        invoiceId: String(ctx.invoice.id),
        paymentIntentId: String(intent.id),
        llcCode: ctx.llcCode,
        careAmountCents: pendingHere,
        feeCents: fee.fee_cents,
        methodKind: method.methodType,
      });
    }

    // The enrollment, AFTER the payment is settled and never before it. Its
    // failure modes are all soft (see recordAutopayEnrollment): a family whose
    // card just cleared is not shown an error because a future convenience
    // could not be recorded.
    const autopay: AutopayResult = savingForAutopay
      ? await (async () => {
          const outcome = autopayOutcomeFromPaymentIntent(intent);
          if (!outcome) return noAutopay("We couldn't save your payment method for automatic payments. Please contact the billing office.");
          return await recordAutopayEnrollment(supabase, {
            residentId: ctx.invoice.resident_id ? String(ctx.invoice.resident_id) : null,
            llcCode: ctx.llcCode,
            // loadContext already selected both off accounting_invoice and then
            // threw them away. They are the invoice's own answer to "whose bill
            // is this", which is exactly the question the autopay row needs.
            payerAliasId: ctx.invoice.payer_alias_id ? String(ctx.invoice.payer_alias_id) : null,
            billingProfileId: ctx.invoice.billing_profile_id ? String(ctx.invoice.billing_profile_id) : null,
            billerName: ctx.billerName,
            customerId,
            paymentMethodId: intent?.payment_method,
            stripeKey: ctx.stripeKey,
            day: autopayRequest!.day,
            outcome,
          });
        })()
      // The payer ASKED and it did not happen — say which of the two reasons it
      // was, rather than blaming a missing email for both. Neither is an error
      // response: the money moved, and it stays moved.
      : autopayRequest
        // The payer ASKED and it did not happen. Say which shortfall it was.
        // The missing-binding case is named first: it is a gap in the invoice's
        // own record — no billing profile on it to attach the authorization to
        // — and the billing office is the only party that can close it. Note
        // what does NOT happen: the payment is untouched. They paid this
        // invoice, that stands, and only the standing authorization is refused.
        ? !ctx.autopayEligible
          ? noAutopay("Your payment went through. We couldn't set up automatic payments because this invoice isn't linked to a billing profile we can charge going forward. Please contact the billing office and they can set it up for you.")
          : !customerId
            ? noAutopay("We couldn't set up automatic payments because there's no billing email on file. Please contact the billing office.")
            : noAutopay("Your payment went through, but your payment method wasn't saved for automatic payments. Please contact the billing office to set that up.")
        : noAutopay();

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
      // Every invoice this payment covers, oldest first — whether the payer
      // chose them or the cascade will. A payer who sent more than the invoice
      // asked for is owed an account of where it went.
      allocation_mode: request.mode,
      applied_invoices: allocationJson(allocation),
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
      autopay,
    });
  }

  // ── autopay_finalize ──────────────────────────────────────────────────────
  // The pay page calls this after the browser finished a next-action step (3DS,
  // bank login, microdeposit setup) on a payment that was ALSO saving a method.
  // We re-read the PaymentIntent from Stripe rather than believing what the
  // browser reports about it, for the same reason `pay` re-reads the
  // ConfirmationToken: the browser sat in the middle of that round trip.
  //
  // This charges nothing and it cannot charge anything — it reads one intent
  // and writes one enrollment row.
  if (action === "autopay_finalize") {
    const piId = body?.payment_intent_id;
    if (!isStripeId(piId)) return json({ ok: false, error: "bad_payment_intent" }, 400);

    const day = parseChargeDay(body?.charge_day_of_month);
    const r = await stripeGet(ctx.stripeKey, `payment_intents/${encodeURIComponent(piId)}`);
    const intent = (r.body as any) ?? {};
    if (!r.ok || !intent?.id) return json({ ok: false, error: "payment_intent_unreadable" }, 404);

    // Same ownership check the receipt action makes: the token presenting the
    // intent must be the token that created it, or a live link on this LLC
    // could enroll its own resident against somebody else's payment.
    if (String(intent?.metadata?.pay_token_id ?? "") !== ctx.link.token) {
      return json({ ok: false, error: "not_for_this_link" }, 403);
    }
    // The day comes from the intent's metadata, which the SERVER wrote at
    // charge time. The request's copy is only a fallback for an intent created
    // before that metadata existed.
    const storedDay = parseChargeDay(Number(intent?.metadata?.autopay_day ?? NaN));
    const chargeDay = storedDay ?? day;
    if (chargeDay === null) return json({ ok: true, autopay: noAutopay() });

    // The binding check again, on the second entry point. `pay` already refused
    // an unbound invoice, so reaching here means a request that skipped it —
    // and this action is reachable with only a pay token and a SetupIntent id.
    // upsert_resident_autopay would refuse the write anyway; refusing here is
    // what turns that into a sentence the payer can read.
    if (!ctx.autopayEligible) {
      return json({ ok: true, autopay: noAutopay("We couldn't set up automatic payments because this invoice isn't linked to a billing profile we can charge. Please contact the billing office.") });
    }

    const outcome = autopayOutcomeFromPaymentIntent(intent);
    if (!outcome) {
      return json({ ok: true, autopay: noAutopay("We couldn't save your payment method for automatic payments. Please contact the billing office.") });
    }

    const autopay = await recordAutopayEnrollment(supabase, {
      residentId: ctx.invoice.resident_id ? String(ctx.invoice.resident_id) : null,
      llcCode: ctx.llcCode,
      payerAliasId: ctx.invoice.payer_alias_id ? String(ctx.invoice.payer_alias_id) : null,
      billingProfileId: ctx.invoice.billing_profile_id ? String(ctx.invoice.billing_profile_id) : null,
      billerName: ctx.billerName,
      customerId: String(intent?.customer ?? "") || null,
      paymentMethodId: intent?.payment_method,
      stripeKey: ctx.stripeKey,
      day: chargeDay,
      outcome,
    });
    return json({ ok: true, autopay });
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

    // ── EVERY invoice this payment covered, not just the one on the link ──
    // Read from the payment rows themselves wherever they exist, so a receipt
    // states what the database DID rather than what we predicted it would do.
    const applied = await appliedInvoices(supabase, String(intent.id), intent?.metadata);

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
      applied: applied.rows,
      appliedSettled: applied.settled,
    });

    return json({
      ok: true,
      pdf_base64: pdfBase64,
      filename: `receipt-${ctx.invoice.number || intent.id}.pdf`,
      applied_invoices: allocationJson(applied.rows),
      applied_settled: applied.settled,
    });
  }

  return json({ ok: false, error: "unknown_action" }, 400);
});

// ── enroll_quote / enroll_only / enroll_finalize ─────────────────────────────
// The standalone /enroll/<token> page: autopay sign-up for a resident who is
// NOT paying an invoice today.
//
// A SetupIntent, not a PaymentIntent. The distinction is the entire point of
// this path: a SetupIntent collects and verifies a payment method and creates
// the recurring mandate WITHOUT an amount and without a charge. There is no
// amount parameter anywhere below, and adding one would make this a payment
// page with no invoice behind it.
async function handleEnrollAction(
  supabase: ReturnType<typeof createClient>,
  action: string,
  body: any,
): Promise<Response> {
  const resolved = await loadEnrollContext(supabase, body?.token);
  if (!resolved.ok) return resolved.response;
  const ctx = resolved.ctx;

  // ── enroll_quote ──────────────────────────────────────────────────────────
  if (action === "enroll_quote") {
    // Show what is already on file, so a payer who enrolled last month sees
    // "you're already set up" instead of silently replacing their own method.
    //
    // SCOPED TO THE BOUND PAYER, not to the resident. Filtering by resident
    // alone would show the daughter a payee service's saved bank account as if
    // it were hers — a stranger's last4 on her screen — and would tell her she
    // was already enrolled when she was not. One active autopay per (resident,
    // billing_profile) is what the unique index now enforces, and this is the
    // same question asked of the same key.
    const { data: existing } = await supabase
      .from("resident_autopay")
      .select("status, method_kind, method_last4, method_brand, charge_day_of_month")
      .eq("resident_id", ctx.residentId)
      .eq("billing_profile_id", ctx.billingProfileId)
      .in("status", ["active", "paused"])
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    return json({
      ok: true,
      biller_name: ctx.billerName,
      resident_initial_lastname: ctx.residentName,
      publishable_key: ctx.publishableKey,
      autopay_min_day: MIN_CHARGE_DAY,
      autopay_max_day: MAX_CHARGE_DAY,
      fee_policy_text: FEE_POLICY_TEXT,
      existing_autopay: existing
        ? {
            status: existing.status,
            charge_day_of_month: existing.charge_day_of_month,
            method_label: autopayMethodLabel({
              method_kind: existing.method_kind as "card" | "us_bank_account",
              card_funding: null,
              method_last4: existing.method_last4 ?? null,
              method_brand: existing.method_brand ?? null,
            }),
          }
        : null,
    });
  }

  // ── enroll_only ───────────────────────────────────────────────────────────
  if (action === "enroll_only") {
    const request = resolveAutopayRequest({ ...body, save_for_autopay: true });
    if (!request) {
      return json({ ok: false, error: "invalid_enrollment", message: `Pick a day between ${MIN_CHARGE_DAY} and ${MAX_CHARGE_DAY} and agree to the authorization above.` }, 400);
    }

    const method = await readConfirmationToken(ctx.stripeKey, body?.confirmation_token_id);
    if ("error" in method) return method.error;

    // No Customer, no enrollment — a saved method has to be attached to
    // somebody, and a Customer with no email is not an identity. This is a hard
    // failure HERE (unlike on the pay page) because there is no payment to
    // protect: enrolling is the only thing this request was for.
    const email = await resolveBoundProfileEmail(supabase, ctx.billingProfileId);
    const customerId = await findOrCreateCustomer(supabase, ctx.stripeKey, ctx.llcCode, email, {
      residentName: ctx.residentName,
      residentId: ctx.residentId,
    });
    if (!customerId) {
      return json({ ok: false, error: "no_billing_identity", message: "We couldn't set up automatic payments because there's no billing email on file for this resident. Please contact the billing office." }, 409);
    }

    const form = new URLSearchParams();
    form.set("confirm", "true");
    form.set("confirmation_token", method.id);
    form.set("customer", customerId);
    // off_session is the whole authorization: it tells Stripe this method will
    // be charged when the payer is NOT present, and for a bank debit it is what
    // records the recurring mandate.
    form.set("usage", "off_session");
    // BOTH types, mirroring the Elements group, for the same reason as the pay
    // path above. EnrollAutopayPage.jsx mounts ['card', 'us_bank_account'] and
    // mints its ConfirmationToken with { elements }, so the SetupIntent
    // confirmed against that token must declare the same list in the same
    // order. Narrowing it to the single selected type is the identical bug that
    // broke every ACH payment on Aug 27 2026 — see the pay action above.
    form.set("payment_method_types[0]", "card");
    form.set("payment_method_types[1]", "us_bank_account");
    form.set("return_url", `${PORTAL_BASE}/enroll/${ctx.link.token}`);
    form.set("description", `Autopay enrollment — ${ctx.residentName}`);
    form.set("metadata[llc_id]", ctx.llcCode);
    form.set("metadata[resident_id]", ctx.residentId);
    form.set("metadata[enroll_token_id]", ctx.link.token);
    form.set("metadata[autopay_day]", String(request.day));
    // The binding travels ON the SetupIntent as well as into the row, so
    // enroll_finalize — which re-reads the intent from Stripe rather than
    // trusting the browser — recovers the same payer the link named, and so a
    // Stripe-side investigation can tell which payer a saved method belongs to
    // without a database lookup.
    form.set("metadata[payer_alias_id]", ctx.payerAliasId);
    form.set("metadata[billing_profile_id]", ctx.billingProfileId);

    // A retried POST reuses the same SetupIntent instead of attaching a second
    // copy of the method.
    const si = await stripePost(ctx.stripeKey, "setup_intents", form, `enroll:${ctx.link.token}:${method.id}`);
    const intent = (si.body as any) ?? {};
    if (!si.ok) {
      const err = intent?.error ?? {};
      logStripeFailure("setup_intents.create", ctx.llcCode, method.methodType, si.status, err);
      return json({
        ok: false,
        error: "setup_failed",
        message: err?.message ?? "We couldn't save that payment method. Please check your details or try another one.",
        stripe_code: err?.code ?? null,
      }, 402);
    }

    const status = String(intent?.status ?? "");
    const outcome = autopayOutcomeFromSetupIntent(intent);
    if (!outcome) {
      return json({ ok: false, error: "setup_not_completed", status, message: "We couldn't save that payment method. Please try again or use another one." }, 402);
    }

    // Write the row NOW, at whatever status Stripe's answer justifies, rather
    // than waiting for the payer to finish. A payer who closes the tab
    // mid-verification has still given the authorization, and the record of it
    // must not depend on them coming back — enroll_finalize only ever upgrades
    // 'paused' to 'active', it does not create the authorization.
    const autopay = await recordAutopayEnrollment(supabase, {
      residentId: ctx.residentId,
      llcCode: ctx.llcCode,
      payerAliasId: ctx.payerAliasId,
      billingProfileId: ctx.billingProfileId,
      billerName: ctx.billerName,
      customerId,
      paymentMethodId: intent?.payment_method,
      stripeKey: ctx.stripeKey,
      day: request.day,
      outcome,
    });

    if (autopay.enrolled && autopay.status === "active") {
      await supabase.from("autopay_enroll_link")
        .update({ status: "used", used_at: new Date().toISOString() })
        .eq("id", ctx.link.id);
    }

    return json({
      ok: true,
      status,
      // requires_action covers all three of 3DS, bank login, and microdeposits.
      // The page runs stripe.handleNextAction and then calls enroll_finalize.
      requires_action: status === "requires_action" || status === "requires_confirmation",
      client_secret: intent?.client_secret ?? null,
      setup_intent_id: intent?.id ?? null,
      autopay,
    });
  }

  // ── enroll_finalize ───────────────────────────────────────────────────────
  // After the browser's next-action step. Re-reads the SetupIntent from Stripe
  // — Stripe's status is the answer, not the browser's report of it — and
  // settles the enrollment row. This is how a bank account that finished
  // verification moves from 'paused' to 'active' on the SAME row.
  if (action === "enroll_finalize") {
    const siId = body?.setup_intent_id;
    if (!isStripeId(siId)) return json({ ok: false, error: "bad_setup_intent" }, 400);

    const r = await stripeGet(ctx.stripeKey, `setup_intents/${encodeURIComponent(siId)}`);
    const intent = (r.body as any) ?? {};
    if (!r.ok || !intent?.id) return json({ ok: false, error: "setup_intent_unreadable" }, 404);

    if (String(intent?.metadata?.enroll_token_id ?? "") !== ctx.link.token) {
      return json({ ok: false, error: "not_for_this_link" }, 403);
    }

    const day = parseChargeDay(Number(intent?.metadata?.autopay_day ?? NaN));
    if (day === null) return json({ ok: true, autopay: noAutopay() });

    const outcome = autopayOutcomeFromSetupIntent(intent);
    if (!outcome) {
      return json({ ok: true, autopay: noAutopay("We couldn't save that payment method. Please try again or use another one.") });
    }

    // From the LINK, not from the intent's metadata. The two agree (enroll_only
    // wrote the metadata off this same context) and the link is the record that
    // cannot have been edited in Stripe's dashboard between the two calls.
    const autopay = await recordAutopayEnrollment(supabase, {
      residentId: ctx.residentId,
      llcCode: ctx.llcCode,
      payerAliasId: ctx.payerAliasId,
      billingProfileId: ctx.billingProfileId,
      billerName: ctx.billerName,
      customerId: String(intent?.customer ?? "") || null,
      paymentMethodId: intent?.payment_method,
      stripeKey: ctx.stripeKey,
      day,
      outcome,
    });

    if (autopay.enrolled && autopay.status === "active") {
      await supabase.from("autopay_enroll_link")
        .update({ status: "used", used_at: new Date().toISOString() })
        .eq("id", ctx.link.id);
    }

    return json({ ok: true, status: String(intent?.status ?? ""), autopay });
  }

  return json({ ok: false, error: "unknown_action" }, 400);
}

// ── PNI (personal needs / incidentals) ───────────────────────────────────────
// A SECOND PAYABLE, NOT A SECOND CHECKOUT. Everything below reuses the pieces
// the invoice rail already proved — computeFee, readConfirmationToken,
// resolveAmount, findOrCreateCustomer, the double-submit claim, the two-element
// payment_method_types list — and differs only in WHAT is owed and WHERE the
// settlement lands.
//
// ── WHAT PNI IS ─────────────────────────────────────────────────────────────
// A running account, not an invoice: the home buys things for a resident
// (purchases), the family puts money in (deposits), and owed = purchases -
// deposits. So there is no invoice number, no due date, and no snapshot. The
// link quotes the LIVE owed amount at page load, because by the time a family
// opens a statement a new purchase may have posted.
//
// ── THE BALANCE IS NEVER RECOMPUTED HERE ────────────────────────────────────
// get_pni_outstanding() is the single source of truth and this function only
// READS it. Note the RPC filters to owed >= p_min_owed, so "no row for this
// resident" IS "nothing owed" — that is the token's real expiry, checked live
// on every request, exactly the way loadContext checks an invoice balance.
//
// ── NO AUTOPAY ──────────────────────────────────────────────────────────────
// Deliberately absent, not forgotten. PNI amounts vary month to month and there
// is no billing_profile to bind an authorization to, so there is nothing an
// enrollment row could name. The pay page renders no checkbox and this lane
// reads no autopay fields.
const PNI_ACTIONS = new Set(["pni_quote", "pni_prepare", "pni_pay"]);

interface PniContext {
  link: Record<string, any>;
  residentId: string;
  llcCode: string;
  stripeKey: string;
  publishableKey: string;
  facilityName: string;
  billerName: string;
  residentName: string;
  owedCents: number;
  payerEmail: string | null;
}

type PniCtx = { ok: true; ctx: PniContext } | { ok: false; response: Response };

/**
 * Token → everything, for the PNI payable. The mirror of loadContext, and the
 * same contract: every PNI action calls this first and none of them may bypass
 * it, because this is where the link, the revocation, the live balance, the
 * pilot flag and the Stripe keys are all proven at once against live rows.
 */
async function loadPniContext(
  supabase: ReturnType<typeof createClient>,
  token: unknown,
): Promise<PniCtx> {
  const fail = (error: string, message: string, status = 404) =>
    ({ ok: false as const, response: json({ ok: false, error, message }, status) });

  if (!isToken(token)) return fail("invalid_link", "This payment link isn't valid. Please use the link you were sent.");

  const { data: link, error: linkErr } = await supabase
    .from("pni_pay_link")
    .select("id, token, resident_id, llc_id, status, expires_at, stripe_customer_id, pay_in_flight_at, used_at, revoked_at")
    .eq("token", token)
    .maybeSingle();
  if (linkErr) return fail("lookup_failed", "We couldn't open this payment link. Please try again.", 500);
  if (!link) return fail("invalid_link", "This payment link isn't valid. Please use the link you were sent.");
  if (link.status === "revoked" || link.revoked_at) {
    return fail("link_revoked", "This payment link has been cancelled. Please contact the billing office.", 410);
  }
  // expires_at is NULL on every minted row and NULL means NEVER EXPIRES — these
  // links get printed inside statement PDFs that families open months later, so
  // age is not a stop condition. The column exists as a manual kill switch, and
  // this is the null-tolerant test used everywhere the token is validated.
  if (link.expires_at && new Date(link.expires_at).getTime() <= Date.now()) {
    return fail("link_expired", "This payment link has expired. Please contact the billing office for a new one.", 410);
  }

  const residentId = String(link.resident_id ?? "");

  // ── The live balance ──────────────────────────────────────────────────────
  // One read of the one function that owns this arithmetic. No filter argument
  // beyond the default minimum, and no re-derivation of purchases - deposits
  // anywhere in this file.
  const { data: outstanding, error: owedErr } = await supabase
    .rpc("get_pni_outstanding", { p_min_owed: 0.01 });
  if (owedErr) return fail("lookup_failed", "We couldn't open this account. Please try again.", 500);
  const row = (outstanding ?? []).find((r: any) => String(r?.resident_id) === residentId);
  if (!row) {
    return fail("pni_paid", "This account is paid in full. Nothing is due.", 410);
  }

  const owedCents = centsOf(row.owed);
  if (owedCents <= 0) {
    return fail("pni_paid", "This account is paid in full. Nothing is due.", 410);
  }

  // llc_id comes from the LIVE balance row (which derives it from the placement
  // chain), never from the stale copy on the link: a resident who transferred to
  // another LLC's home must have the payment land on the LLC that now holds the
  // account, not on the one that held it when the link was minted.
  const llcCode = String(row.llc_id ?? "");
  const { data: llc } = await supabase
    .from("llc")
    .select("llc_id, name, dba_name, hosted_checkout_enabled")
    .eq("llc_id", llcCode)
    .maybeSingle();
  if (!llc?.hosted_checkout_enabled) {
    // Same kill switch as the invoice rail: flipping the flag off disables every
    // outstanding link for that LLC instantly.
    return fail("hosted_checkout_disabled", "Online payment isn't available for this account. Please contact the billing office.", 403);
  }

  const stripeKey = resolveStripeKey(llcCode);
  const publishableKey = resolveStripePublishableKey(llcCode);
  if (!stripeKey || !publishableKey) {
    return fail("stripe_unavailable", "Online payment isn't available right now. Please contact the billing office.", 503);
  }

  const { data: resident } = await supabase
    .from("resident")
    .select("id, first_name, last_name, responsible_party_email")
    .eq("id", residentId)
    .maybeSingle();

  const payerEmail = String(resident?.responsible_party_email ?? "").trim() || null;

  return {
    ok: true,
    ctx: {
      link,
      residentId,
      llcCode,
      stripeKey,
      publishableKey,
      // Same external-facing rule as the invoice page: the "#NN " prefix is a
      // CRM label and never appears on a family's screen.
      facilityName: cleanFacilityName(row.facility_name),
      billerName: String(llc.dba_name ?? "").trim() || String(llc.name ?? "").trim(),
      // First initial + last name, the same privacy posture the invoice page
      // uses — this URL is a bearer token that may be forwarded or printed.
      residentName: residentLabel(resident?.first_name, resident?.last_name),
      owedCents,
      payerEmail,
    },
  };
}

/**
 * pni_quote / pni_prepare / pni_pay.
 *
 * Dispatched BEFORE loadContext, so an invoice token can never reach this code
 * and a PNI token can never reach the invoice code. The two rails share helpers
 * and share nothing else.
 */
async function handlePniAction(
  supabase: ReturnType<typeof createClient>,
  action: string,
  body: any,
): Promise<Response> {
  const resolved = await loadPniContext(supabase, body?.token);
  if (!resolved.ok) return resolved.response;
  const ctx = resolved.ctx;

  // ── pni_quote ─────────────────────────────────────────────────────────────
  // Screen 1. The live owed amount and the fee POLICY — never a fee number, for
  // the same reason the invoice rail can't give one yet: the fee depends on
  // whether the card is credit, which is unknowable until a method is entered.
  if (action === "pni_quote") {
    return json({
      ok: true,
      payable_type: "pni",
      facility_clean_name: ctx.facilityName,
      biller_name: ctx.billerName,
      resident_initial_lastname: ctx.residentName,
      care_amount_cents: ctx.owedCents,   // default: pay it all
      balance_cents: ctx.owedCents,
      min_payment_cents: MIN_PAYMENT_CENTS,
      currency: "usd",
      fee_policy_text: FEE_POLICY_TEXT,
      publishable_key: ctx.publishableKey,
      // No autopay keys. See the header — there is nothing to bind one to.
    });
  }

  // ── pni_prepare ───────────────────────────────────────────────────────────
  // Screen 2. Read the ConfirmationToken from Stripe, compute the exact fee for
  // THIS method, charge nothing.
  if (action === "pni_prepare") {
    // A PNI running account has no invoices behind it and no cascade to reach
    // them, so the cap is what is owed — unchanged by the account-balance work
    // on the invoice rail. Passed explicitly rather than defaulted so a future
    // reader cannot mistake it for an oversight.
    const amount = resolveAmount(body?.amount_to_pay_cents, ctx.owedCents, ctx.owedCents);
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
      no_fee_reason: fee.fee_cents > 0
        ? null
        : method.methodType === "us_bank_account"
          ? "No fee — bank account"
          : `No fee — ${method.cardFunding === "debit" ? "debit" : method.cardFunding === "prepaid" ? "prepaid" : ""} card`.replace(/\s+/g, " ").trim(),
    });
  }

  // ── pni_pay ───────────────────────────────────────────────────────────────
  // The charge. Everything is recomputed from scratch: the amount is re-checked
  // against the LIVE owed figure, the ConfirmationToken is re-read from Stripe,
  // and the fee is recomputed from that read. Nothing the browser returned from
  // pni_prepare is trusted.
  if (action === "pni_pay") {
    // A PNI running account has no invoices behind it and no cascade to reach
    // them, so the cap is what is owed — unchanged by the account-balance work
    // on the invoice rail. Passed explicitly rather than defaulted so a future
    // reader cannot mistake it for an oversight.
    const amount = resolveAmount(body?.amount_to_pay_cents, ctx.owedCents, ctx.owedCents);
    if ("error" in amount) return amount.error;

    // Double-submit guard, the same compare-and-swap the invoice rail uses: one
    // concurrent request wins, and a claim older than the stale window belonged
    // to a crashed request and is reclaimable.
    const staleIso = new Date(Date.now() - IN_FLIGHT_STALE_MS).toISOString();
    const { data: claimed } = await supabase
      .from("pni_pay_link")
      .update({ pay_in_flight_at: new Date().toISOString() })
      .eq("id", ctx.link.id)
      .or(`pay_in_flight_at.is.null,pay_in_flight_at.lt.${staleIso}`)
      .select("id");
    if (!claimed || claimed.length === 0) {
      return json({ ok: false, error: "already_in_flight", message: "We're still processing your payment. Please wait a moment before trying again." }, 409);
    }
    const release = () => supabase.from("pni_pay_link").update({ pay_in_flight_at: null }).eq("id", ctx.link.id);

    const method = await readConfirmationToken(ctx.stripeKey, body?.confirmation_token_id);
    if ("error" in method) { await release(); return method.error; }

    const fee = computeFee(amount.cents, method.methodType, method.cardFunding);

    const customerId = await findOrCreateCustomer(supabase, ctx.stripeKey, ctx.llcCode, ctx.payerEmail, {
      residentName: ctx.residentName,
      residentId: ctx.residentId,
    });

    const form = new URLSearchParams();
    form.set("amount", String(fee.total_cents));
    form.set("currency", "usd");
    form.set("confirm", "true");
    form.set("confirmation_token", method.id);
    // BOTH types, matching the Elements group PniPayPage mounts. Stripe stamps
    // the group's payment_method_types onto the ConfirmationToken and then
    // requires the PaymentIntent to declare the SAME list — narrowing to the
    // one selected type is rejected before the charge is attempted. That is the
    // Aug 27 2026 ACH outage (fixed in PR #692). Do not narrow this.
    form.set("payment_method_types[0]", "card");
    form.set("payment_method_types[1]", "us_bank_account");
    form.set("return_url", `${PORTAL_BASE}/pay-pni/${ctx.link.token}`);
    form.set("description", `Personal needs account — ${ctx.residentName}`);
    if (customerId) form.set("customer", customerId);
    // There is no autopay on PNI, so nothing here ASKS to save a method. This
    // line exists only because Stripe requires the intent's setup_future_usage
    // to match the token's, and a token is immutable: if one ever arrives
    // carrying off_session the intent must agree or the payment 402s. The
    // method ends up attached to the Customer and inert — no autopay row is
    // written on this rail, and nothing can charge it.
    if (method.setupFutureUsage === "off_session") form.set("setup_future_usage", "off_session");

    // ── The metadata contract with stripe-webhook ─────────────────────────
    // payable_type is what routes the settlement into the PNI lane, and
    // care_amount_cents is what that lane deposits. The webhook READS the split
    // and never re-derives it — one fee implementation, and it already ran.
    form.set("metadata[payable_type]", "pni");
    form.set("metadata[resident_id]", ctx.residentId);
    form.set("metadata[llc_id]", ctx.llcCode);
    form.set("metadata[pni_pay_link_id]", String(ctx.link.id));
    form.set("metadata[pay_token_id]", ctx.link.token);
    form.set("metadata[care_amount_cents]", String(amount.cents));
    form.set("metadata[fee_cents]", String(fee.fee_cents));
    form.set("metadata[fee_kind]", fee.fee_kind);
    form.set("metadata[fee_basis_points]", String(fee.fee_basis_points));
    form.set("metadata[card_funding]", method.cardFunding ?? "");

    const idemKey = `pni:${ctx.link.token}:${method.id}:${fee.total_cents}`;
    const pi = await stripePost(ctx.stripeKey, "payment_intents", form, idemKey);
    const intent = (pi.body as any) ?? {};

    if (!pi.ok) {
      await release();
      const err = intent?.error ?? {};
      logStripeFailure("payment_intents.create", ctx.llcCode, method.methodType, pi.status, err);
      return json({
        ok: false,
        error: "payment_failed",
        message: err?.message ?? "We couldn't complete that payment. Please check your details or try another payment method.",
        decline_code: err?.decline_code ?? null,
        stripe_code: err?.code ?? null,
      }, 402);
    }

    const status = String(intent?.status ?? "");

    // ── The fee record, written at CREATE time ────────────────────────────
    // Not at settlement: the fee is money Stripe is collecting right now, and
    // this row is also the settlement's idempotency key (payment_intent_id is
    // UNIQUE). Best-effort in the same sense recordPendingPayment is —
    // the payment has already been accepted by Stripe and nothing here may
    // undo it, so a failure is logged and swallowed. stripe-webhook inserts
    // the row itself if it is missing, so a swallowed failure here cannot lose
    // the fee.
    if (intent?.id) {
      const { error: payErr } = await supabase.from("pni_payment").insert({
        resident_id: ctx.residentId,
        llc_id: ctx.llcCode,
        payment_intent_id: String(intent.id),
        care_amount_cents: amount.cents,
        fee_cents: fee.fee_cents,
        method_kind: method.methodType,
        status: status === "succeeded" ? "succeeded" : "processing",
      });
      if (payErr) console.error(`[pay-portal] pni_payment insert failed: ${payErr.message}`);
    }

    // 3DS / bank verification — hand back the client_secret and release the
    // claim, because the family is about to act again.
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

    const accepted = status === "succeeded" || status === "processing";
    if (!accepted) {
      await release();
      return json({ ok: false, error: "payment_not_completed", status, message: "That payment didn't go through. Please try again or use another payment method." }, 402);
    }

    // Stamp the link. status stays 'issued' ON PURPOSE — this is a running
    // account, so the link must keep working for the next balance as well as
    // this one. used_at records the first successful use, not the death of the
    // token.
    await supabase.from("pni_pay_link").update({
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
      facility_clean_name: ctx.facilityName,
      resident_initial_lastname: ctx.residentName,
      settlement_note: method.methodType === "us_bank_account"
        ? "Bank payments take 3–5 business days to clear. We'll apply it to the account once it settles."
        : null,
    });
  }

  return json({ ok: false, error: "unknown_action" }, 400);
}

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
  /** Every invoice this payment covered, oldest first. May be empty. */
  applied?: AllocationRow[];
  /** True when read from posted payment rows; false when still in flight. */
  appliedSettled?: boolean;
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

  // ── WHAT THIS PAYMENT COVERED ───────────────────────────────────────────
  // One payment can settle several invoices — the payer may have chosen them,
  // or `cascade_payment_to_oldest()` may have applied the surplus to the oldest
  // unpaid ones. Either way the receipt names each invoice and the amount
  // against it, because "Invoice LLC0011-INV-2026-0023 ... $15,850.00" on its
  // own tells a payer nothing about where their money went.
  //
  // ⚠️ SAME MONEY, SEEN TWICE. These lines are the ONE total above, broken up —
  // not additional payments. Said in as many words, because a reconciler
  // reading a receipt that lists 14 amounts will otherwise go hunting for
  // deposits that never existed.
  const applied = r.applied ?? [];
  if (applied.length > 1) {
    y -= 34;
    text(r.appliedSettled === false ? "WILL BE APPLIED TO" : "APPLIED TO", 54, y, 9, bold, GRAY);
    y -= 16;
    for (const row of applied) {
      // A page holds ~30 of these; anything beyond that is summarised rather
      // than drawn off the bottom edge.
      if (y < 90) {
        text(`… and ${applied.length - applied.indexOf(row)} more invoice(s).`, 54, y, 9, font, GRAY);
        y -= 14;
        break;
      }
      text(`Invoice ${row.number}`, 66, y, 10);
      right(dollars(row.amountCents), 558, y, 10);
      y -= 15;
    }
    y -= 4;
    text(
      "Same money, applied across invoices — not an additional payment received.",
      54, y, 8.5, font, GRAY,
    );
    y -= 6;
  }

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
