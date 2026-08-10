/**
 * paymentFees (shared Edge Function helper)
 * ─────────────────────────────────────────────────────────────────────────────
 * The ONE place a payer-facing fee is computed. pay-portal's `prepare` (display)
 * and `pay` (charge) both call this, so the number a family is shown and the
 * number they are charged cannot drift apart.
 *
 * THE FEE IS NEVER TAKEN FROM THE CLIENT. The browser tells us nothing about the
 * fee — it hands over a ConfirmationToken id, the server retrieves that token
 * from Stripe, reads the method type and card funding off Stripe's own response,
 * and computes the fee here. A client claiming "funding: credit" or "fee: 0"
 * changes nothing.
 *
 * ── CARD SURCHARGE (credit cards ONLY) ──────────────────────────────────────
 *   fee = min( round(care * 2.9%) + 30c , round(care * 3%) )
 *
 * The 3% arm is a HARD CAP, and it is not a nicety — US card-network surcharge
 * rules cap a surcharge at the merchant's cost of acceptance and at 3% of the
 * transaction (Visa/Mastercard). The +$0.30 fixed component is what would push
 * a small payment past that ceiling (on $10, 2.9% + 30c = 5.9%), so the cap is
 * what keeps every amount compliant. Never remove it; never raise it.
 *
 * ── FUNDING ALLOW-LIST — the single most important rule in this file ─────────
 * A surcharge is applied if and ONLY if funding === 'credit'. Debit, prepaid,
 * and unknown are all zero. This is an ALLOW-list, not a deny-list, on purpose:
 * surcharging a US debit or prepaid card is prohibited outright (Durbin), and
 * 'unknown' is exactly the case where we cannot prove the card is creditable —
 * so the failure mode of an unrecognised value must be "no fee", never "fee".
 * Any refactor that turns this into `funding !== 'debit'` is a compliance bug.
 *
 * ── ACH PROCESSING FEE ──────────────────────────────────────────────────────
 *   fee = min( round(care * 0.8%) , $5.00 )
 *
 * Called a PROCESSING FEE, never a surcharge — "surcharge" is card-network
 * vocabulary with card-network rules attached, and this is a bank debit. The
 * label lives in FEE_LABELS below so no caller has to remember that.
 *
 * All arithmetic is in integer CENTS. No floats, no dollars, no rounding at the
 * call site.
 */

export type FeeKind = "card_surcharge" | "ach_processing" | "none";

/** Card surcharge rate, in basis points (2.9%). */
export const CARD_SURCHARGE_BPS = 290;
/** Card surcharge fixed component, in cents ($0.30). */
export const CARD_SURCHARGE_FIXED_CENTS = 30;
/** Hard ceiling on any card surcharge, in basis points (3% of the care amount). */
export const CARD_SURCHARGE_CAP_BPS = 300;
/** ACH processing fee rate, in basis points (0.8%). */
export const ACH_FEE_BPS = 80;
/** Hard ceiling on the ACH processing fee, in cents ($5.00). */
export const ACH_FEE_CAP_CENTS = 500;

/** The ONLY card funding value that may ever be surcharged. */
export const SURCHARGEABLE_FUNDING = "credit";

/**
 * Payer-facing label for each fee kind. "Surcharge" is used for cards and ONLY
 * for cards; the bank-debit fee is a "Processing fee".
 */
export const FEE_LABELS: Record<FeeKind, string> = {
  card_surcharge: "Credit card surcharge",
  ach_processing: "Processing fee",
  none: "No fee",
};

export interface FeeQuote {
  /** The fee, in cents. Always >= 0. */
  fee_cents: number;
  /** Which fee rule produced it. */
  fee_kind: FeeKind;
  /** The rate that produced it, in basis points (0 when there is no fee). */
  fee_basis_points: number;
  /** Payer-facing label for this fee line. */
  fee_label: string;
  /** care + fee, in cents — the amount actually charged. */
  total_cents: number;
  /** Normalised method type, as read off Stripe ('card' | 'us_bank_account' | other). */
  method_type: string | null;
  /** Normalised card funding, as read off Stripe. null for non-card methods. */
  card_funding: string | null;
}

/**
 * Compute the fee for one payment.
 *
 * @param careAmountCents The amount of CARE being paid, in cents — the amount
 *   the family chose (partial payments are allowed, so this is NOT necessarily
 *   the invoice balance). Must be a positive integer.
 * @param methodType `payment_method_preview.type` from the ConfirmationToken,
 *   as returned by Stripe ('card' | 'us_bank_account' | …).
 * @param cardFunding `payment_method_preview.card.funding` from the
 *   ConfirmationToken ('credit' | 'debit' | 'prepaid' | 'unknown'), or null for
 *   a non-card method.
 */
export function computeFee(
  careAmountCents: number,
  methodType: string | null | undefined,
  cardFunding: string | null | undefined,
): FeeQuote {
  if (!Number.isInteger(careAmountCents) || careAmountCents <= 0) {
    throw new Error(`computeFee: careAmountCents must be a positive integer (got ${careAmountCents})`);
  }

  const type = typeof methodType === "string" ? methodType : null;
  const funding = typeof cardFunding === "string" ? cardFunding : null;

  // ── Bank debit ────────────────────────────────────────────────────────────
  if (type === "us_bank_account") {
    const fee = Math.min(
      Math.round((careAmountCents * ACH_FEE_BPS) / 10_000),
      ACH_FEE_CAP_CENTS,
    );
    return quote(careAmountCents, fee, "ach_processing", ACH_FEE_BPS, type, null);
  }

  // ── Card ──────────────────────────────────────────────────────────────────
  // ALLOW-LIST: credit and nothing else. debit / prepaid / unknown / null all
  // fall through to the no-fee return below, which is also what an unrecognised
  // future funding value does.
  if (type === "card" && funding === SURCHARGEABLE_FUNDING) {
    const uncapped =
      Math.round((careAmountCents * CARD_SURCHARGE_BPS) / 10_000) + CARD_SURCHARGE_FIXED_CENTS;
    const cap = Math.round((careAmountCents * CARD_SURCHARGE_CAP_BPS) / 10_000);
    const fee = Math.min(uncapped, cap);
    return quote(careAmountCents, fee, "card_surcharge", CARD_SURCHARGE_BPS, type, funding);
  }

  // ── Everything else pays exactly the care amount ──────────────────────────
  return quote(careAmountCents, 0, "none", 0, type, type === "card" ? funding : null);
}

function quote(
  careCents: number,
  feeCents: number,
  kind: FeeKind,
  bps: number,
  methodType: string | null,
  cardFunding: string | null,
): FeeQuote {
  // A negative fee is unreachable by the arithmetic above, but clamping here
  // means no downstream caller has to defend against one.
  const fee = Math.max(0, feeCents);
  return {
    fee_cents: fee,
    fee_kind: fee > 0 ? kind : "none",
    fee_basis_points: fee > 0 ? bps : 0,
    fee_label: fee > 0 ? FEE_LABELS[kind] : FEE_LABELS.none,
    total_cents: careCents + fee,
    method_type: methodType,
    card_funding: cardFunding,
  };
}

/**
 * The disclosure a payer must be able to read BEFORE they enter a payment
 * method. Card brands are named because the surcharge rules that cap this fee
 * are the card networks' own.
 */
export const FEE_POLICY_TEXT =
  "Credit card payments (Visa, Mastercard, Discover, American Express) carry a surcharge of 2.9% + $0.30, " +
  "capped at 3% of the amount you pay. The surcharge is not greater than our cost of accepting the card. " +
  "Debit and prepaid cards are never surcharged. Bank account (ACH) payments carry a 0.8% processing fee, " +
  "capped at $5.00. You will see the exact amount before you confirm, and you can switch payment methods first.";
