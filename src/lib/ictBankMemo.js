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

// Assemble `${head}${middle}${suffix}`, hard-capped at 35 chars by truncating
// ONLY the variable middle (last name or group reference) so the prefix and any
// fixed suffix (the searchable anchors) always survive intact. Never leaves a
// trailing space (e.g. a zero-budget clip with no suffix). Returns the string
// plus whether the cap actually cut the middle.
function capMiddle(head, middle, suffix) {
  const full = `${head}${middle}${suffix}`;
  if (full.length <= MAX_LEN) {
    return { text: full.replace(/\s+$/, ""), wasTruncated: false };
  }
  const budget = MAX_LEN - head.length - suffix.length;
  const text = `${head}${middle.slice(0, Math.max(0, budget))}${suffix}`.replace(/\s+$/, "");
  return { text, wasTruncated: true };
}

// Shared builder for both public exports. Returns { text, wasTruncated }, or null
// when no memo applies (reason maps to no prefix, or the branch's anchor is empty).
function buildMemo({ reasonLabel, lastName, homeNumber, groupReference, residentCount } = {}) {
  const prefix = PREFIX_BY_REASON[String(reasonLabel || "").trim().toLowerCase()] || null;
  if (!prefix) return null;

  const head = `${prefix} - `;
  const last = String(lastName || "").trim().toUpperCase();

  // MULTI-RESIDENT branch: more than one resident, or no single last name to
  // anchor on → the shared group reference is the memo anchor (no home suffix).
  if (residentCount > 1 || !last) {
    const ref = String(groupReference || "").trim().toUpperCase();
    if (!ref) return null;
    return capMiddle(head, ref, "");
  }

  // SINGLE-RESIDENT branch: last name + optional home-number suffix.
  const homeSuffix =
    homeNumber != null && String(homeNumber).trim() !== ""
      ? ` #${String(homeNumber).trim()}`
      : "";
  return capMiddle(head, last, homeSuffix);
}

/**
 * Build the Chase bank memo string, or null when no memo applies.
 *
 * Two shapes:
 *   - SINGLE resident: `${PREFIX} - ${LASTNAME}${ #HM}`  e.g. "MC MISAPPLIED - SMITH #13"
 *   - MULTI resident (a group check spanning residents): `${PREFIX} - ${GROUPREF}`
 *     — the shared group reference is the only stable anchor across residents, so
 *     there is no last name or home-number suffix.
 *
 * @param {object} args
 * @param {string} [args.reasonLabel]   The selected reason category's label text.
 * @param {string} [args.lastName]      Resident last name (single-resident case).
 * @param {string|number|null} [args.homeNumber]  Facility home number (single case).
 * @param {string} [args.groupReference]  Shared group reference (multi-resident case).
 * @param {number} [args.residentCount]   Distinct residents in the group (multi case).
 * @returns {string|null}  The memo (≤35 chars, no trailing space), or null when
 *   the reason maps to no prefix, or the branch's anchor value is empty.
 */
export function ictBankMemo(args = {}) {
  return buildMemo(args)?.text ?? null;
}

/**
 * Same memo as ictBankMemo(), but returns metadata: { text, wasTruncated }.
 * `wasTruncated` is true only when the 35-char cap actually cut the variable
 * middle (last name or group reference). When no memo applies, returns
 * { text: null, wasTruncated: false } so callers can read `.text` uniformly.
 *
 * @param {object} args  Same shape as ictBankMemo().
 * @returns {{ text: string|null, wasTruncated: boolean }}
 */
export function ictBankMemoMeta(args = {}) {
  return buildMemo(args) ?? { text: null, wasTruncated: false };
}

export default ictBankMemo;
