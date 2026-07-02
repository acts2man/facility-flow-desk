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
 * A shared check_group_id is required when a single check produces more than one
 * linked row — either because a PNI deposit was carved out (payment row(s) +
 * pni_transaction row) OR because the invoice portion was split across multiple
 * payment rows. A lone single-invoice, no-PNI payment needs no group.
 */
export function needsCheckGroupId({ pniPortion = 0, paymentRowCount = 0 }) {
  return (Number(pniPortion) || 0) > CENTS || (Number(paymentRowCount) || 0) > 1;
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
