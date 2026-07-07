/**
 * ictBankMemo — pure builder for the ready-to-paste Chase transfer memo shown on
 * the Intercompany Transfer dialog. DISPLAY ONLY: this string is never persisted,
 * never sent to confirm/create, and never touches the DB. It exists so the OM can
 * paste a consistent, searchable memo into the Chase transfer so reporting can
 * later trace the money.
 *
 * Framework-free (no React, no base44) so the mapping + 35-char truncation math is
 * unit-testable in isolation, mirroring checkGroupPosting.js.
 *
 * Format:  `${PREFIX} - ${LASTNAME}${ ` #${homeNumber}`}`   e.g. "MC MISAPPLIED - SMITH #13"
 *
 * The whole string is hard-capped at 35 characters (Chase memo limit). When it
 * overflows, ONLY the last-name portion is truncated — the prefix and the ` #NN`
 * home suffix are the searchable anchors and are always kept intact.
 */

// Chase memo field hard limit.
const MAX_LEN = 35;

// Reason label → memo prefix. Matched case-insensitively on the trimmed label.
// Any reason not listed here (Consulting Fees, Intercompany Loan, custom reasons,
// …) intentionally yields NO memo.
const PREFIX_BY_REASON = {
  "paid into wrong bank account": "MC MISAPPLIED",
  "payer sent payment to wrong llc": "MC MISAPPLIED",
  "internal deposit error (our mistake)": "INTERNAL ERR",
};

/**
 * Build the Chase bank memo, or null when no memo applies.
 *
 * @param {object} args
 * @param {string} [args.reasonLabel]  The selected reason category's label text.
 * @param {string} [args.lastName]     Resident last name (cased for display here).
 * @param {string|number|null} [args.homeNumber]  Facility home number (optional).
 * @returns {string|null}  The memo string (≤35 chars, no trailing space), or null
 *   when the reason maps to no prefix or the last name is empty.
 */
export function ictBankMemo({ reasonLabel, lastName, homeNumber } = {}) {
  const prefix = PREFIX_BY_REASON[String(reasonLabel || "").trim().toLowerCase()] || null;
  if (!prefix) return null;

  const last = String(lastName || "").trim().toUpperCase();
  if (!last) return null;

  const homeSuffix =
    homeNumber != null && String(homeNumber).trim() !== ""
      ? ` #${String(homeNumber).trim()}`
      : "";

  const head = `${prefix} - `;
  let full = `${head}${last}${homeSuffix}`;

  // 35-char hard cap: shrink ONLY the last-name portion so prefix + home suffix
  // (the searchable anchors) survive intact.
  if (full.length > MAX_LEN) {
    const budget = MAX_LEN - head.length - homeSuffix.length;
    const clippedLast = last.slice(0, Math.max(0, budget));
    full = `${head}${clippedLast}${homeSuffix}`;
  }

  // Never leave a trailing space (e.g. a zero-budget clip with no home suffix).
  return full.replace(/\s+$/, "");
}

export default ictBankMemo;
