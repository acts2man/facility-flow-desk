/**
 * autopayBinding (shared Edge Function helper)
 * ─────────────────────────────────────────────────────────────────────────────
 * THE ONE RULE, in one place.
 *
 *   An autopay authorization belongs to a BILLING PROFILE. It may only ever be
 *   charged for invoices carrying that same billing_profile_id. A profile's
 *   saved method is never charged for another profile's invoice, in either
 *   direction.
 *
 * Every payer type may enroll — MasterCare, CalAIM, Kaiser, ILS, ASC, Alta,
 * Sutter, Private Pay, Charity. There is no category, class or "eligible payer"
 * test here or anywhere else, and there must not be one added: what keeps a
 * family's card off a program's balance is not a filter on WHO may enroll, it
 * is the binding on the row that was written when they did.
 *
 * ── WHY THIS IS A MODULE AND NOT AN INLINE PREDICATE ────────────────────────
 * A rule that is re-typed at each call site is a rule until somebody re-types
 * it slightly differently. This is the single place the match is decided, so
 * pay-portal's "may this invoice offer autopay?" and the charge job's "which
 * authorization answers for this invoice?" (PR3b) cannot drift apart: they call
 * the same two functions, and src/lib/__tests__/autopayBinding.test.js proves
 * the cross-profile case can never match.
 *
 * NOTHING HERE CHARGES ANYTHING. This module decides what a charge would be
 * ALLOWED to reach. The debit itself is PR3b and does not exist yet.
 */

/** The three ids an autopay row needs. Every field non-empty, by construction. */
export interface AutopayBinding {
  residentId: string;
  billingProfileId: string;
  payerAliasId: string;
}

/** The shape read off accounting_invoice. Loose on purpose — Supabase hands back `any`. */
export interface InvoiceLike {
  resident_id?: unknown;
  billing_profile_id?: unknown;
  payer_alias_id?: unknown;
}

/** The shape read off resident_autopay. */
export interface AutopayRowLike {
  resident_id?: unknown;
  billing_profile_id?: unknown;
  status?: unknown;
  [key: string]: unknown;
}

/** An id is present only if it is a non-blank string. `null`, `undefined` and "" are all absent. */
function id(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed === "" ? null : trimmed;
}

/**
 * The invoice's binding, or null when it does not carry a complete one.
 *
 * ALL THREE ids are required, and payer_alias_id is required for a concrete
 * reason rather than for symmetry: upsert_resident_autopay refuses a write with
 * either half of the binding missing ('missing_payer_binding'), so an invoice
 * with a profile and no alias can be offered autopay but can never record it.
 * Six open invoices in this database are in exactly that state. Treating them
 * as unbound keeps the checkbox off a page that could not honour it; the fix
 * for those six is their missing payer_alias_id, not a looser rule here.
 */
export function invoiceAutopayBinding(invoice: InvoiceLike | null | undefined): AutopayBinding | null {
  const residentId = id(invoice?.resident_id);
  const billingProfileId = id(invoice?.billing_profile_id);
  const payerAliasId = id(invoice?.payer_alias_id);
  if (!residentId || !billingProfileId || !payerAliasId) return null;
  return { residentId, billingProfileId, payerAliasId };
}

/**
 * May THIS authorization be charged for THIS invoice?
 *
 * Resident AND billing profile must both match, and the row must be active.
 *
 * What is deliberately NOT here, because each one is a way the wrong payer gets
 * charged:
 *   * no match on resident alone — that is the whole bug the binding replaced;
 *   * no fallback to payer_alias when the profiles differ — two profiles share
 *     one alias whenever a family member and a payee service both pay a
 *     resident's private balance, and they are not the same money;
 *   * no "closest" or "most recent" row — a near miss is a miss;
 *   * no LLC-level or facility-level widening.
 *
 * A 'paused' row (ACH awaiting micro-deposit verification) is NOT chargeable:
 * the authorization exists but the method is not usable yet.
 */
export function autopayRowMatchesInvoice(
  row: AutopayRowLike | null | undefined,
  invoice: InvoiceLike | null | undefined,
): boolean {
  const binding = invoiceAutopayBinding(invoice);
  if (!binding) return false;

  const rowResident = id(row?.resident_id);
  const rowProfile = id(row?.billing_profile_id);
  if (!rowResident || !rowProfile) return false;
  if (String(row?.status ?? "") !== "active") return false;

  return rowResident === binding.residentId && rowProfile === binding.billingProfileId;
}

/**
 * The authorization that answers for this invoice, or null.
 *
 * Returns null — never a guess — when zero rows match. It also returns null
 * when more than one does, which the unique index
 * ux_resident_autopay_one_active_per_profile makes impossible: if that ever
 * fires, the database has two live authorizations for one payer and picking
 * either is picking a card at random. Refusing is the only safe answer, and the
 * caller (PR3b) is expected to raise it rather than charge.
 */
export function selectAutopayForInvoice<T extends AutopayRowLike>(
  rows: readonly T[] | null | undefined,
  invoice: InvoiceLike | null | undefined,
): T | null {
  if (!Array.isArray(rows)) return null;
  const matches = rows.filter((row) => autopayRowMatchesInvoice(row, invoice));
  return matches.length === 1 ? matches[0] : null;
}
