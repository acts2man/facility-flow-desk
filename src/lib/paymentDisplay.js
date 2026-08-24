/**
 * paymentDisplay — DISPLAY-ONLY helpers for rendering AccountingPayment rows in
 * the Payment History surfaces (PaymentHistory.jsx, InvoiceDrawer.jsx).
 *
 * Nothing here mutates data or affects billing/invoice math. It only decides how
 * existing payment fields are presented: which reference numbers are worth
 * showing, how to group split checks visually, and how to turn a poster email
 * into a user's display name.
 */

/**
 * "Junk" reference values — a reference_number equal (case-insensitive, trimmed)
 * to one of these is really just the payment method typed into the ref box, not a
 * real check/transaction number, so it is NOT rendered and NEVER used to group.
 * The stored value is left untouched; this is display filtering only.
 *
 * Single source of truth, shared by both Payment History surfaces.
 */
export const JUNK_REFERENCE_VALUES = [
  "cash",
  "check",
  "ach",
  "cc",
  "card",
  "credit card",
  "debit",
  "zelle",
  "wire",
  "money order",
  "mo",
];

const JUNK_REFERENCE_SET = new Set(JUNK_REFERENCE_VALUES);

/** Trimmed string form of a reference_number ("" when null/undefined). */
export function normalizeReference(ref) {
  return String(ref ?? "").trim();
}

/**
 * True when a reference_number is present AND not a junk/method value — i.e.
 * worth displaying and eligible for split-check grouping.
 */
export function isMeaningfulReference(ref) {
  const r = normalizeReference(ref);
  if (!r) return false;
  return !JUNK_REFERENCE_SET.has(r.toLowerCase());
}

/**
 * The reference to display, or null when there's nothing meaningful to show.
 * (Returns the original trimmed value — casing preserved.)
 */
export function displayReference(ref) {
  return isMeaningfulReference(ref) ? normalizeReference(ref) : null;
}

/**
 * Group a resident's live payments for display. Payments that share the same
 * MEANINGFUL reference_number + payment_date + resident_id collapse into one
 * group (a split check across multiple invoices); everything else stays a single
 * row. Junk/empty references never group, even on the same date.
 *
 * Input order is preserved (groups anchor at their first payment). Returns an
 * ordered array of:
 *   { type: "single", key, payment }
 *   { type: "group",  key, reference_number, payment_date, method, status,
 *                     posted_by_email, payments: [...], total }
 */
export function groupResidentPayments(payments = []) {
  const byKey = new Map();
  const order = [];
  for (const p of payments) {
    const ref = displayReference(p?.reference_number);
    const canGroup = !!(ref && p?.payment_date && p?.resident_id);
    const key = canGroup ? `grp:${p.resident_id}|${p.payment_date}|${ref}` : `single:${p?.id}`;
    if (!byKey.has(key)) {
      byKey.set(key, []);
      order.push(key);
    }
    byKey.get(key).push(p);
  }
  return order.map((key) => {
    const rows = byKey.get(key);
    if (rows.length === 1) {
      return { type: "single", key, payment: rows[0] };
    }
    const first = rows[0];
    const total = rows.reduce((s, r) => s + (r.amount || 0), 0);
    return {
      type: "group",
      key,
      reference_number: displayReference(first.reference_number),
      payment_date: first.payment_date,
      method: first.method,
      status: first.status,
      posted_by_email: first.posted_by_email,
      payments: rows,
      total,
    };
  });
}

/** Distinct non-empty poster emails present in a set of payments. */
export function distinctPosterEmails(payments = []) {
  const set = new Set();
  for (const p of payments) {
    const e = String(p?.posted_by_email ?? "").trim();
    if (e) set.add(e);
  }
  return [...set];
}

/**
 * Build a lowercased-email -> display name lookup from User records. Only users
 * with a non-empty name are included, so callers cleanly fall back to the raw
 * email when no name is available.
 */
export function buildPosterNameMap(users = []) {
  const map = new Map();
  for (const u of users) {
    const email = String(u?.email ?? "").trim().toLowerCase();
    if (!email) continue;
    const name = String(u?.full_name ?? "").trim();
    if (name && name.toLowerCase() !== email) map.set(email, name);
  }
  return map;
}

/**
 * Resolve a poster email to a display name, falling back to the raw email when
 * no matching user / name is available.
 */
export function resolvePosterName(email, nameByEmail) {
  const e = String(email ?? "").trim();
  if (!e) return "";
  const name = nameByEmail?.get?.(e.toLowerCase());
  return name || e;
}

/**
 * Distinct attachment URLs across the payments of a split-check group.
 *
 * A split check is ONE physical check applied to several invoices: the posting
 * flow stamps the same uploaded image(s) onto every row of the split, so the raw
 * union would repeat the same photo once per child row. Dedupe (first-seen order
 * preserved) so the check's proof of payment renders once, at the check level.
 *
 * Display only — reads `attachment_urls` and nothing else.
 */
export function groupAttachmentUrls(payments = []) {
  const set = new Set();
  for (const p of payments) {
    for (const url of p?.attachment_urls || []) {
      const u = String(url ?? "").trim();
      if (u) set.add(u);
    }
  }
  return [...set];
}
