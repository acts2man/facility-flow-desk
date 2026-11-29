/**
 * Who may get a payment receipt: a client MIRROR of the database rule, used only to decide what to SHOW. The database
 * decides what is ALLOWED: the render-payment-receipt Edge Function refuses everyone for whom
 * public.can_use_billing_money_tables() is false when called as that login (owner decision 2026-11-29), answering
 * { ok: false, error: "not allowed" }.
 *
 * It is the SAME seat rule as the billing-documents bucket and the billing-contact write gate, so there is deliberately
 * ONE client copy (billingContactWriteAccess.js, tested there against the migration text) and this file only names the
 * question. Known blind spot, safe direction: a temporary finance_access_grant is a table the client does not load, so a
 * login whose ONLY money access is such a grant is hidden the button; hiding a control never grants anything.
 *
 * Pass the REAL login's values (actualUser / actualFunctionalRole / actualAdditionalRoles), not the "view as" values:
 * the database session, and so the check, is always the real login.
 */
import { canWriteBillingContacts } from '@/lib/billingContactWriteAccess';

/** Same seat rule as public.can_use_billing_money_tables(). */
export function canGetPaymentReceipt(seat) {
  return canWriteBillingContacts(seat || {});
}

export default canGetPaymentReceipt;
