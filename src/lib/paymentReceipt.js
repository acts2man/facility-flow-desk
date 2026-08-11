/**
 * paymentReceipt — client helper for the "Receipt" action on a payment row.
 *
 * Invokes the read-only `render-payment-receipt` Edge Function (routed through
 * the strangler dispatcher as `renderPaymentReceipt`) and opens the returned PDF
 * in a new tab. Mirrors InvoiceList.handleViewInvoicePDF's proven
 * base64 -> blob -> window.open path exactly, so the viewer's native download
 * button keeps working.
 *
 * Split-check grouping: when this payment shares a non-empty reference_number
 * AND payment_date with another live (non-voided) payment for the same resident,
 * we pass group_by_reference:true so the function renders ONE combined receipt
 * (one line per invoice). Single payments pass group_by_reference:false.
 */
import { base44 } from "@/api/base44Client";
import { isMeaningfulReference, normalizeReference } from "@/lib/paymentDisplay";
import { isCarePayment } from "@/lib/paymentKind";

/**
 * True when `payment` is part of a split check — i.e. another live payment in
 * `allPayments` shares the same MEANINGFUL reference_number and payment_date.
 * Junk/method reference values (see paymentDisplay.JUNK_REFERENCE_VALUES) never
 * count as a split, so two "cash" payments on the same day are not grouped.
 */
export function isSplitCheckPayment(payment, allPayments = []) {
  const ref = normalizeReference(payment?.reference_number);
  if (!isMeaningfulReference(ref)) return false;
  return allPayments.some(
    (p) =>
      p &&
      p.id !== payment.id &&
      !p.is_soft_deleted &&
      // PR2: a Stripe surcharge / processing-fee row shares the care row's
      // reference_number (the invoice number) and payment_date, so without this
      // it would read as a split check and silently auto-enable the GROUPED
      // receipt — printing the fee as part of the amount received. A fee is not
      // a second slice of one physical check.
      isCarePayment(p) &&
      normalizeReference(p.reference_number) === ref &&
      p.payment_date === payment.payment_date,
  );
}

/**
 * Generate + open the receipt PDF for a payment.
 * @param {object} payment       the AccountingPayment row
 * @param {object} [opts]
 * @param {object[]} [opts.allPayments]  the resident's payments (for split detection)
 * @param {boolean} [opts.groupByReference]  explicit override; when omitted, the
 *        flag is auto-detected from allPayments via isSplitCheckPayment.
 * @returns {Promise<{ ok: boolean, error?: string }>}
 */
export async function generatePaymentReceipt(payment, { allPayments = [], groupByReference } = {}) {
  if (!payment?.id) return { ok: false, error: "Missing payment" };
  if (payment.is_soft_deleted) return { ok: false, error: "Payment is voided" };

  const group_by_reference = typeof groupByReference === "boolean"
    ? groupByReference
    : isSplitCheckPayment(payment, allPayments);

  const response = await base44.functions.invoke("renderPaymentReceipt", {
    payment_id: payment.id,
    group_by_reference,
  });

  const data = response?.data;
  if (!data?.ok || !data?.pdf_base64) {
    return { ok: false, error: data?.error || "Failed to generate receipt" };
  }

  // base64 -> blob -> open (identical to the invoice PDF path in InvoiceList).
  const byteCharacters = atob(data.pdf_base64);
  const byteNumbers = new Array(byteCharacters.length);
  for (let i = 0; i < byteCharacters.length; i++) {
    byteNumbers[i] = byteCharacters.charCodeAt(i);
  }
  const byteArray = new Uint8Array(byteNumbers);
  const blob = new Blob([byteArray], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  window.open(url, "_blank");
  // Defer the revoke well past any realistic user download so Chrome's viewer
  // "download" button (which re-fetches the blob URL) doesn't fail — same reason
  // and timeout as InvoiceList.handleViewInvoicePDF.
  setTimeout(() => URL.revokeObjectURL(url), 600000);

  return { ok: true };
}

/**
 * Email the receipt PDF for a payment via the same `render-payment-receipt`
 * Edge Function, passing `email_to`. The function renders the identical PDF and
 * sends it through Resend (sandbox-aware: while invoice delivery is in sandbox
 * mode ALL receipt mail is redirected to the bookkeeping inbox). No DB writes.
 *
 * @param {object} payment       the AccountingPayment row
 * @param {object} opts
 * @param {string} opts.emailTo   recipient entered in the dialog
 * @param {object[]} [opts.allPayments]  the resident's payments (for split detection)
 * @param {boolean} [opts.groupByReference]  explicit override; when omitted, the
 *        flag is auto-detected from allPayments via isSplitCheckPayment.
 * @returns {Promise<{ ok: boolean, to?: string[], sandboxed?: boolean, error?: string }>}
 */
export async function emailPaymentReceipt(payment, { emailTo, allPayments = [], groupByReference } = {}) {
  if (!payment?.id) return { ok: false, error: "Missing payment" };
  if (payment.is_soft_deleted) return { ok: false, error: "Payment is voided" };
  const to = String(emailTo ?? "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    return { ok: false, error: "Enter a valid email address" };
  }

  const group_by_reference = typeof groupByReference === "boolean"
    ? groupByReference
    : isSplitCheckPayment(payment, allPayments);

  const response = await base44.functions.invoke("renderPaymentReceipt", {
    payment_id: payment.id,
    group_by_reference,
    email_to: to,
  });

  const data = response?.data;
  if (!data?.ok || !data?.sent) {
    return { ok: false, error: data?.error || "Failed to send receipt" };
  }
  return { ok: true, to: data.to, sandboxed: data.sandboxed };
}
