/**
 * Display labels for AccountingPayment attachments (resident billing only).
 *
 * `accounting_payment.attachment_urls` is a bare `text[]` of URLs — there is no
 * label/type/kind column and no payment-attachment table, so a label can only be
 * DERIVED at render time. The previous derivation read meaning into array
 * position (index 0 = "Check Image", index 1 = "Receipt", else "File N"), which
 * was wrong: on the resident billing side every attachment is a photo of the
 * same physical check (front/back, or a re-shoot appended later via Edit
 * Payment). Nothing in the data distinguishes a "receipt" — as of Aug 2026 all
 * 260 stored files sat on `method = 'check'` payments, and the 9 files that
 * rendered as "Receipt" were second photos of a check.
 *
 * Vendor / accounts-payable receipts are a different surface entirely: they live
 * on `bank_transaction.receipt_url`, `pni_transaction.receipt_url`, and
 * `receipt_pending.receipt_url(s)` — different tables, different columns, and
 * their own components. This helper must NOT be used there.
 *
 * Labeling is by COUNT, not by position, so a label never asserts anything the
 * data does not support:
 *
 *   1 attachment  -> "Check Image"
 *   n attachments -> "Check Image 1" ... "Check Image n"
 *
 * @param {number} index - zero-based position in `attachment_urls`
 * @param {number} total - total number of attachments on the payment
 * @returns {string} label to display
 */
export function paymentAttachmentLabel(index, total) {
  return total > 1 ? `Check Image ${index + 1}` : "Check Image";
}

export default paymentAttachmentLabel;
