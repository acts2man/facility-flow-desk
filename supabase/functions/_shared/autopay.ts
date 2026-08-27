/**
 * autopay (shared Edge Function helper)
 * ─────────────────────────────────────────────────────────────────────────────
 * The vocabulary of an autopay enrollment: the day, the consent wording, and
 * how a Stripe PaymentMethod is flattened into the columns resident_autopay
 * stores.
 *
 * NOTHING HERE CHARGES ANYTHING. This module is enrollment-only, by design and
 * by scope — the recurring charge is PR2. If a future edit adds a charge here,
 * it is in the wrong file.
 *
 * ── THE CONSENT TEXT IS COMPOSED SERVER-SIDE ────────────────────────────────
 * buildConsentText() is the single source of the wording, and pay-portal hands
 * the composed string to the page to DISPLAY. The browser then sends it back,
 * and the server stores its own copy anyway. That is not redundant paranoia: a
 * consent record the client can author is not evidence of anything, and this
 * row is the only proof that a later off-session debit was authorized. The
 * client's copy is used for exactly one thing — proving the payer was shown
 * *some* authorization line before the box could be ticked.
 */

/** Day-of-month bounds. 31 is allowed; short months fall back to their last day. */
export const MIN_CHARGE_DAY = 1;
export const MAX_CHARGE_DAY = 31;

/** The hour, in Pacific time, that PR2's job will charge at. Stored as prose in the consent line. */
export const CHARGE_TIME_LABEL = "1:00 PM Pacific";

/**
 * Validate a client-supplied day of month.
 *
 * Returns null for anything that is not an integer in [1, 31] — including the
 * string "15", because a client that cannot send a number cannot be trusted to
 * have sent the number the payer picked.
 */
export function parseChargeDay(raw: unknown): number | null {
  if (typeof raw !== "number" || !Number.isInteger(raw)) return null;
  if (raw < MIN_CHARGE_DAY || raw > MAX_CHARGE_DAY) return null;
  return raw;
}

const ORDINAL_SUFFIX: Record<number, string> = { 1: "st", 2: "nd", 3: "rd" };

/** "1st", "2nd", "3rd", "11th", "21st" — for a sentence a family reads, not a log line. */
export function ordinal(n: number): string {
  const rem100 = n % 100;
  // 11th, 12th, 13th are the exceptions to the last-digit rule.
  if (rem100 >= 11 && rem100 <= 13) return `${n}th`;
  const suffix = ORDINAL_SUFFIX[n % 10] ?? "th";
  return `${n}${suffix}`;
}

/**
 * The fee sentence inside the authorization.
 *
 * WHY IT IS IN THE CONSENT AT ALL. The amount debited is NOT the invoice
 * balance — it is the balance plus whatever computeFee() adds for the method on
 * file. A consent that authorizes "the balance due" and then debits more than
 * the balance due is authorizing the wrong number, and for a card surcharge that
 * is a disclosure the card networks require in its own right. The payer agrees
 * to the fee here or the fee is not agreed to.
 *
 * WHY BOTH FEES ARE NAMED IN ONE SENTENCE. This wording is composed before a
 * payment method exists: AutopayOptIn fetches it for the chosen DAY, and on the
 * enroll page there is no method at all yet. Naming only one fee would be wrong
 * half the time. So both are named, each by its own name.
 *
 * THE TWO NAMES ARE NOT INTERCHANGEABLE, and this is the one line to be careful
 * editing. They mirror FEE_LABELS in _shared/paymentFees.ts exactly:
 * card_surcharge -> "surcharge", ach_processing -> "processing fee". A bank
 * debit is NEVER a surcharge — a surcharge is a card-network term of art with
 * card-network rules attached (credit only, capped, separately disclosed), and
 * applying the word to an ACH debit misdescribes the charge.
 *
 * "calculated at the time of the payment" is the honest tense: the fee depends
 * on the amount and on whether the card is credit, neither of which is known on
 * the day the payer signs up.
 */
export const AUTOPAY_FEE_DISCLOSURE =
  "The amount charged will include the balance due plus the applicable card surcharge " +
  "(credit cards only) or bank account processing fee, calculated at the time of the payment.";

/**
 * The authorization, in the payer's own language.
 *
 * Everything material to the debit is in the sentence: WHO is charging, WHAT
 * amount ("the balance due", not a fixed figure — the amount varies month to
 * month and a consent naming a fixed sum would be false), WHEN, what happens in
 * a month too short for the chosen day, and how to stop it. A consent line that
 * omits the variable amount or the cancellation route is not a usable
 * authorization for a recurring debit.
 *
 * @param billerName The LLC actually billing — never a hardcoded org name.
 *   Each LLC is its own biller on its own Stripe account.
 * @param day 1–31, already validated by parseChargeDay.
 */
export function buildConsentText(billerName: string, day: number): string {
  const biller = String(billerName || "").trim() || "the facility";
  const shortMonth = day > 28
    ? ` If a month does not have a ${ordinal(day)} day, the payment is made on the last day of that month.`
    : "";
  return (
    `I authorize ${biller} to automatically charge this saved payment method on the ` +
    `${ordinal(day)} of each month, at about ${CHARGE_TIME_LABEL}, for the balance due on that ` +
    `month's invoice.${shortMonth} The amount will vary from month to month. ` +
    `${AUTOPAY_FEE_DISCLOSURE} ` +
    `I can cancel this authorization at any time by contacting the facility.`
  );
}

/** What resident_autopay stores about the saved method. */
export interface AutopayMethodFacts {
  method_kind: "card" | "us_bank_account";
  card_funding: string | null;
  method_last4: string | null;
  method_brand: string | null;
}

/**
 * Flatten a Stripe PaymentMethod object into the four columns we keep.
 *
 * Read from the PAYMENT METHOD, not from the ConfirmationToken preview the
 * browser produced earlier: the preview is what Stripe thought before the
 * method existed, and the saved method is what will actually be charged. They
 * are usually identical; when they are not, the saved one is the truth.
 *
 * Returns null for any method type we do not support, so an unexpected type can
 * never be written as an enrollment.
 */
export function describeStripeMethod(pm: Record<string, any> | null | undefined): AutopayMethodFacts | null {
  const type = typeof pm?.type === "string" ? pm.type : null;

  if (type === "card") {
    const card = pm?.card ?? {};
    return {
      method_kind: "card",
      // 'credit' | 'debit' | 'prepaid' | 'unknown'. Recorded for PR2's fee
      // computation. ALL fundings enroll — prepaid included, deliberately: a
      // resident paid through SSI onto a prepaid card is exactly who autopay is
      // for, and blocking prepaid would exclude them.
      card_funding: typeof card?.funding === "string" ? card.funding : null,
      method_last4: typeof card?.last4 === "string" ? card.last4 : null,
      method_brand: typeof card?.brand === "string" ? card.brand : null,
    };
  }

  if (type === "us_bank_account") {
    const bank = pm?.us_bank_account ?? {};
    return {
      method_kind: "us_bank_account",
      card_funding: null,
      method_last4: typeof bank?.last4 === "string" ? bank.last4 : null,
      // The bank's name sits where a card brand would, so one column renders
      // both ("Visa ••••4242" / "Wells Fargo ••••6789") with no branching.
      method_brand: typeof bank?.bank_name === "string" ? bank.bank_name : null,
    };
  }

  return null;
}

/** Payer-facing label for a saved method — the same shape on both hosted pages. */
export function autopayMethodLabel(facts: AutopayMethodFacts): string {
  const tail = facts.method_last4 ? ` ••••${facts.method_last4}` : "";
  if (facts.method_kind === "us_bank_account") {
    return `${facts.method_brand || "Bank account"}${tail}`;
  }
  const brand = facts.method_brand
    ? facts.method_brand.charAt(0).toUpperCase() + facts.method_brand.slice(1)
    : "Card";
  return `${brand}${tail}`;
}

/**
 * What the payer is told about a bank account that has not finished verifying.
 *
 * A us_bank_account is only chargeable off-session once VERIFIED. Bank-login
 * verification finishes inside the enrollment request; microdeposit
 * verification takes a few days and finishes when the payer returns and enters
 * two amounts. The enrollment row is written either way — 'paused' until Stripe
 * says the SetupIntent succeeded — so this is the note that goes on it.
 */
export const ACH_PENDING_VERIFICATION_NOTE =
  "Bank account is awaiting verification. Autopay will not charge until the account is verified " +
  "(the payer confirms the two small deposits in their bank statement, usually 1-2 business days).";

/** Same situation, in the words the payer sees on the page. */
export const ACH_PENDING_VERIFICATION_MESSAGE =
  "We still need to verify your bank account. Stripe will send two small deposits to it in the next " +
  "1-2 business days and email you a link to confirm the amounts. Automatic payments start once that's done — " +
  "nothing will be charged automatically before then.";
