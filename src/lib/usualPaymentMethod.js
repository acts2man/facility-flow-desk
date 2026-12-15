/**
 * Usual payment method (TKT-01039).
 *
 * A finance seat records that a resident's payer always pays on its own (Zelle,
 * ACH or a recurring payment). build_collections_worklist then leaves that payer
 * out of the pre-due rows and the "due now, inside grace" rows. Past the payer's
 * grace window it is chased exactly as before, so a payment that never came is
 * still caught.
 *
 * The values mirror the CHECK on public.collection_usual_payment_method.method
 * (migration 20261214224500); usualPaymentMethod.test.js pins the two together.
 * The only writer is public.collections_set_usual_payment_method().
 */

export const USUAL_PAYMENT_METHODS = [
  { value: "none", label: "No usual method (normal reminders)" },
  { value: "zelle", label: "Zelle" },
  { value: "ach", label: "ACH / bank transfer" },
  { value: "recurring", label: "Recurring payment (autopay)" },
];

export const USUAL_PAYMENT_METHOD_VALUES = USUAL_PAYMENT_METHODS.map((m) => m.value);

export const USUAL_PAYMENT_METHOD_NOTE =
  "Payers set to Zelle, ACH or recurring are not chased before the due date or during the grace period. After grace they are followed up as usual. This never changes the invoice, the due date or late fees.";

export function usualPaymentMethodLabel(value) {
  return USUAL_PAYMENT_METHODS.find((m) => m.value === value)?.label || USUAL_PAYMENT_METHODS[0].label;
}

/** The payer ids this resident is billed or chased under, in a stable order. */
export function residentPayerIds({ invoices = [], cases = [] } = {}) {
  const ids = new Set();
  for (const row of [...invoices, ...cases]) {
    if (row?.payer_alias_id) ids.add(row.payer_alias_id);
  }
  return [...ids].sort();
}
