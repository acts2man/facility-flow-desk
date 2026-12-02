/**
 * invoiceDeliveryEmail — adding or correcting the address an invoice is emailed
 * to, after the invoice already exists.
 *
 * WHY THIS EXISTS. An invoice is created with the payer's or profile's email
 * copied onto it as `delivery_email`. When that was blank at create time the
 * invoice lands in `manual_delivery_required`, and InvoiceDeliveryActions shows
 * "Send Now" only once `delivery_email` is set — but nothing in the application
 * could set it. InvoiceFormDialog hides the Delivery Email field when editing an
 * existing invoice, so the only routes were to void and re-create the invoice,
 * or to mark it manually delivered and send it by hand.
 *
 * WHAT THIS IS NOT. Setting an address is a DELIVERY concern, not a billing one.
 * Nothing here touches a total, a balance, a status, a period, a rate or a
 * payer: the update payload is whitelisted to the delivery address and the
 * last-edited stamps, and `buildDeliveryEmailUpdate` is the only place that
 * builds it. Changing who an invoice is emailed to cannot start, stop or alter
 * a resident's billing.
 *
 * Pure: no I/O, no React, so the rules are testable on their own.
 */
import { isValidEmail, normalizeEmail } from "@/lib/emailRecipients";

/**
 * Delivery states where an address can still be set.
 *
 * An ALLOW-LIST, deliberately, for the same reason deliveryCapability uses one:
 * a `delivery_status` added later defaults to NOT editable rather than silently
 * becoming editable.
 *
 *   not_sent                  created, nothing sent yet
 *   manual_delivery_required  no address at create time - the case this fixes
 *   failed                    a send bounced; a wrong address is a common cause
 */
export const EMAIL_EDITABLE_STATUSES = Object.freeze(["not_sent", "manual_delivery_required", "failed"]);

/** A voided invoice is a closed record; nothing about it is edited. */
const isVoid = (invoice) =>
  invoice?.is_void === true || invoice?.voided_at != null || String(invoice?.status ?? "").toLowerCase() === "void";

/**
 * Whether the address can be edited, and if not, the reason a person should see.
 * `{ editable, reason, current }`.
 */
export function getDeliveryEmailEditState(invoice, payerAlias) {
  const current = normalizeEmail(invoice?.delivery_email ?? "") || null;
  if (!invoice?.id) return { editable: false, reason: "No invoice selected.", current };
  if (isVoid(invoice)) return { editable: false, reason: "This invoice is void.", current };
  // Portal-only payers never receive email. This is intentional payer
  // configuration (deliveryCapability, rule 1), so offering an address box here
  // would invite someone to "fix" it by typing one in.
  if (payerAlias?.requires_manual_portal_upload) {
    return { editable: false, reason: "Portal-only payer: this invoice is uploaded to the payer's portal, not emailed.", current };
  }
  const status = String(invoice?.delivery_status ?? "not_sent");
  if (!EMAIL_EDITABLE_STATUSES.includes(status)) {
    return { editable: false, reason: `Already ${status.replace(/_/g, " ")}: the address can no longer be changed here.`, current };
  }
  return { editable: true, reason: null, current };
}

/** `{ ok, email, error }` for a typed address. */
export function validateDeliveryEmail(value) {
  const email = normalizeEmail(value ?? "");
  if (!email) return { ok: false, email: null, error: "Enter an email address." };
  if (!isValidEmail(email)) return { ok: false, email: null, error: "That does not look like an email address." };
  if (email.length > 254) return { ok: false, email: null, error: "That email address is too long." };
  return { ok: true, email, error: null };
}

/**
 * The ONLY update payload this feature writes. Whitelisted by construction:
 * the delivery address plus the last-edited stamps every other action here
 * already writes. No amount, status, period or payer field can leak in.
 */
export function buildDeliveryEmailUpdate(email, actorEmail, now = new Date()) {
  const { ok, email: clean, error } = validateDeliveryEmail(email);
  if (!ok) throw new Error(error);
  return {
    delivery_email: clean,
    last_edited_by_email: actorEmail ?? null,
    last_edited_at: now.toISOString(),
  };
}

/** Audit `field_changes`: old and new, so the register shows what moved. */
export function buildDeliveryEmailFieldChanges(oldEmail, newEmail) {
  return { delivery_email: { old: normalizeEmail(oldEmail ?? "") || null, new: normalizeEmail(newEmail ?? "") || null } };
}

/** True when saving this address would change nothing. */
export const isSameDeliveryEmail = (oldEmail, newEmail) =>
  (normalizeEmail(oldEmail ?? "") || null) === (normalizeEmail(newEmail ?? "") || null);
