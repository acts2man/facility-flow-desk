/**
 * checkGroupPosting — pure helpers for posting one physical check that may cover
 * invoice payment(s) AND a carved-out PNI deposit, and for linking every row a
 * single check produced via a shared check_group_id.
 *
 * Kept framework-free (no React, no base44) so the money math and the
 * group-needed decision are unit-testable in isolation. The dialog
 * (PostPaymentSplitDialog) owns the actual entity writes; this module only
 * decides the numbers and mints the id.
 *
 * MATH DIRECTION (must stay unmistakable in the UI): the amount the user enters
 * is the CHECK TOTAL. The PNI portion is carved OUT of it, so the money left for
 * invoices (and any cash-on-account remainder) is `checkTotal - pniPortion`.
 *   check total $1,050  =  $1,000 to invoices  +  $50 to PNI
 */

const CENTS = 0.005; // half-cent tolerance, matching the dialog's existing epsilon

function round2(n) {
  return Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;
}

/**
 * Compute the invoice / PNI / cash-on-account breakdown for a mixed check.
 *
 * @param {object} args
 * @param {number} args.checkTotal   Full amount the user entered (the check).
 * @param {number} [args.pniPortion] Amount carved out for a PNI deposit (0 = none).
 * @param {number} [args.allocated]  Sum already allocated across invoices.
 * @returns {{
 *   invoiceBudget: number,   // checkTotal - pniPortion: money for invoices + cash
 *   remaining: number,       // invoiceBudget - allocated (>0 held as cash; <0 over-allocated)
 *   isOverpayment: boolean,  // remaining strictly positive → hold remainder as cash on account
 *   isUnderallocated: boolean, // allocated exceeds the invoice budget
 *   pniValid: boolean        // pniPortion strictly between $0 and the full check
 * }}
 */
export function computeMixedCheckSplit({ checkTotal, pniPortion = 0, allocated = 0 }) {
  const total = Number(checkTotal) || 0;
  const pni = Math.max(0, Number(pniPortion) || 0);
  const alloc = Number(allocated) || 0;
  const invoiceBudget = round2(total - pni);
  const remaining = round2(invoiceBudget - alloc);
  return {
    invoiceBudget,
    remaining,
    isOverpayment: remaining > CENTS,
    isUnderallocated: remaining < -CENTS,
    // A PNI portion is only meaningful when it is a strict slice of the check:
    // > $0 (there is a portion) and < the full check (something is left for invoices).
    pniValid: pni > CENTS && pni < total - CENTS,
  };
}

/**
 * A shared check_group_id is required when a single physical check produces more
 * than one linked row. Rows come in two flavours: AccountingPayment rows (split
 * invoice allocations + any held cash-on-account remainders) and pni_transaction
 * rows (one per carved-out PNI deposit). Across a MULTI-RESIDENT check the totals
 * are the sums over every resident section:
 *   group needed  ⇔  (Σ payment rows) + (Σ PNI rows)  >  1
 *
 * @param {object} args
 * @param {number} [args.paymentRowCount] Total AccountingPayment rows the check
 *   will create (invoice allocations + held remainders), summed across sections.
 * @param {number} [args.pniRowCount] Total pni_transaction rows the check will
 *   create, summed across sections. When omitted, a single PNI row is inferred
 *   from a positive `pniPortion` so the legacy single-resident call keeps working.
 * @param {number} [args.pniPortion] Legacy single-resident convenience: a
 *   positive value implies one PNI row when `pniRowCount` is not supplied.
 */
export function needsCheckGroupId({ pniPortion = 0, paymentRowCount = 0, pniRowCount = null }) {
  const pniRows = pniRowCount != null
    ? (Number(pniRowCount) || 0)
    : ((Number(pniPortion) || 0) > CENTS ? 1 : 0);
  return (Number(paymentRowCount) || 0) + pniRows > 1;
}

/**
 * Per-resident section math for a multi-resident check. A section carries the
 * resident's subtotal from the remittance advice, the amount allocated across
 * that resident's open invoices, and an optional PNI portion carved out of the
 * subtotal. The identity the UI must always show is:
 *
 *   subtotal  =  allocated  +  PNI  +  remainder
 *
 * The remainder is held as THAT resident's cash on account (never pooled across
 * residents). It is a valid, expected outcome — the "breakdown unknown" case
 * enters a subtotal and allocates nothing, landing the whole thing as cash.
 *
 * @param {object} args
 * @param {number} args.subtotal     The resident's portion of the check.
 * @param {number} [args.allocated]  Sum allocated across the resident's invoices.
 * @param {number} [args.pniPortion] Amount carved out for a PNI deposit (0 = none).
 * @returns {{
 *   subtotal: number,
 *   pniPortion: number,
 *   allocated: number,
 *   invoiceBudget: number,   // subtotal - pniPortion: money for invoices + cash
 *   remainder: number,       // invoiceBudget - allocated (>0 held as cash)
 *   hasRemainder: boolean,   // remainder strictly positive → hold as cash on account
 *   isOverAllocated: boolean,// allocated (+ PNI) exceeds the subtotal
 *   pniValid: boolean,       // no PNI, or a strict slice 0 < pni < subtotal
 *   isValid: boolean         // postable: positive subtotal, not over-allocated, PNI valid
 * }}
 */
export function computeSectionSplit({ subtotal, allocated = 0, pniPortion = 0 }) {
  const sub = round2(subtotal);
  const pni = Math.max(0, round2(pniPortion));
  const alloc = round2(allocated);
  const invoiceBudget = round2(sub - pni);
  const remainder = round2(invoiceBudget - alloc);
  const pniValid = pni <= CENTS ? true : (pni > CENTS && pni < sub - CENTS);
  return {
    subtotal: sub,
    pniPortion: pni,
    allocated: alloc,
    invoiceBudget,
    remainder,
    hasRemainder: remainder > CENTS,
    isOverAllocated: remainder < -CENTS,
    pniValid,
    isValid: sub > CENTS && remainder >= -CENTS && pniValid,
  };
}

/**
 * Whole-check footer reconciliation across all resident sections. The check
 * total must equal the sum of every section's subtotal, and every section must
 * itself be internally valid (positive, not over-allocated, PNI a strict slice).
 *
 * @param {object} args
 * @param {number} args.checkTotal   The header Total Payment Amount.
 * @param {Array<{subtotal:number,isValid?:boolean}>} [args.sectionSplits]
 *   Results of computeSectionSplit for each section (or plain objects carrying
 *   at least `subtotal`; `isValid` defaults to true when absent).
 * @returns {{
 *   checkTotal: number,
 *   sumSubtotals: number,
 *   difference: number,        // checkTotal - Σ subtotals
 *   matchesTotal: boolean,     // |difference| within a half-cent
 *   sectionsValid: boolean,    // ≥1 section and all sections isValid
 *   isBalanced: boolean        // matchesTotal AND sectionsValid → save allowed
 * }}
 */
export function computeCheckReconciliation({ checkTotal, sectionSplits = [] }) {
  const total = round2(checkTotal);
  const sumSubtotals = round2(
    sectionSplits.reduce((s, x) => s + (Number(x?.subtotal) || 0), 0)
  );
  const difference = round2(total - sumSubtotals);
  const sectionsValid =
    sectionSplits.length > 0 && sectionSplits.every(s => s?.isValid !== false);
  const matchesTotal = Math.abs(difference) <= CENTS;
  return {
    checkTotal: total,
    sumSubtotals,
    difference,
    matchesTotal,
    sectionsValid,
    isBalanced: matchesTotal && sectionsValid,
  };
}

/**
 * Mint a uuid for check_group_id. Prefers crypto.randomUUID (used elsewhere in
 * the app), falling back to an RFC-4122 v4 built from getRandomValues / Math so
 * the value is always a VALID uuid for the uuid column even on old runtimes.
 */
export function genCheckGroupId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant 10xx
  const h = [...bytes].map((b) => b.toString(16).padStart(2, "0"));
  return `${h[0]}${h[1]}${h[2]}${h[3]}-${h[4]}${h[5]}-${h[6]}${h[7]}-${h[8]}${h[9]}-${h[10]}${h[11]}${h[12]}${h[13]}${h[14]}${h[15]}`;
}
