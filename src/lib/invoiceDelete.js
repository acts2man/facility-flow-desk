// Plain-words reason an invoice with payments cannot be deleted. A payment row
// (voided ones included) keeps the invoice in place (accounting_payment_invoice_id_fkey),
// so the screen path for a duplicate is: void its payment, then void the invoice.
export function invoiceDeleteBlockedMessage(invoice, paymentCount) {
  const n = paymentCount === 1 ? "a payment" : `${paymentCount} payments`;
  return `Invoice #${invoice?.number || "Draft"} has ${n} recorded on it, so it can't be deleted. ` +
    "If it is a duplicate of another invoice, void its payment in Payment History, then use Void on this invoice. " +
    "If the payment is real, leave it and ask accounting how to correct the invoice.";
}
