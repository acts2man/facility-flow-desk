/**
 * Billing recipient resolution — the single source of truth for WHICH email a
 * billing profile's invoices go to, and whether staff may change it.
 *
 * Rule (in order):
 *   1. payer_alias.invoice_email          → locked. The alias owns the address;
 *                                           nothing on the profile can override
 *                                           it, and the edit dialog must not
 *                                           offer a way to try.
 *   2. billing_profile.billing_contact_email
 *   3. billing_profile.payer_email
 *   4. nothing → { email: null, source: "none" }. The invoice pipeline's own
 *      last-resort fallback (resident.responsible_party_email) is deliberately
 *      NOT modelled here: it is a delivery-time concern for payers with no
 *      alias email, and this resolver's job is to make it unreachable for
 *      alias-backed payers.
 *
 * The rule keys ONLY off payer_alias.invoice_email being non-blank. No payer
 * name or canonical is special-cased here — do not add one.
 *
 * Pure derivation. Never writes the alias email back onto the profile.
 *
 * NOTE: the Deno edge functions (send-invoices, triggerCatchUpOnProfileCreate,
 * render-invoice-pdf, pay-portal) cannot import this file. Until they are
 * brought in line, the order above is the contract they should match.
 */

const CONTACT_TYPE_LABELS = {
  payee_service: "Payee Service",
  fiduciary: "Fiduciary",
  family: "Family",
  resident: "Resident",
  other: "Billing Contact",
};

const clean = (v) => (typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim());

export function contactTypeLabel(type) {
  return CONTACT_TYPE_LABELS[clean(type)] || "Billing Contact";
}

/**
 * @param {object|null|undefined} profile     billing_profile row (or form state)
 * @param {object|null|undefined} payerAlias  payer_alias row for profile.payer_alias_id
 * @returns {{ email: string|null, source: "payer_alias"|"profile_contact"|"profile_payer"|"none", label: string|null, locked: boolean, aliasName?: string }}
 */
export function resolveBillingRecipient(profile, payerAlias) {
  const aliasEmail = clean(payerAlias?.invoice_email);
  if (aliasEmail) {
    const aliasName = clean(payerAlias?.alias) || "payer alias";
    return {
      email: aliasEmail,
      source: "payer_alias",
      label: `Billed to ${aliasName}`,
      locked: true,
      aliasName,
    };
  }

  const contactEmail = clean(profile?.billing_contact_email);
  if (contactEmail) {
    return {
      email: contactEmail,
      source: "profile_contact",
      label: `Billed to ${contactTypeLabel(profile?.billing_contact_type)}`,
      locked: false,
    };
  }

  const payerEmail = clean(profile?.payer_email);
  if (payerEmail) {
    return {
      email: payerEmail,
      source: "profile_payer",
      label: "Billed to Payer Email",
      locked: false,
    };
  }

  return { email: null, source: "none", label: null, locked: false };
}
