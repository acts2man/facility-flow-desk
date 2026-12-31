// How a PNI deposit was paid. The Add PNI Deposit form asks for it so a check posted only to a resident's PNI
// account reaches Check Deposits (the database queues a PNI deposit whose method is 'check', or whose method is
// blank and whose reference is a check number: check_deposit_open_for_pni in migration 20270103101700).
// Values match the ones Post Payment already writes to pni_transaction.payment_method.
export const PNI_PAYMENT_METHODS = [
  { value: "check", label: "Check" },
  { value: "cash", label: "Cash" },
  { value: "ach", label: "ACH / bank transfer" },
  { value: "credit_card", label: "Card" },
  { value: "other", label: "Other" },
];

const VALUES = new Set(PNI_PAYMENT_METHODS.map((m) => m.value));

/** The stored value for the form, or "" when it is blank or not one we offer. */
export function pniMethodForForm(value) {
  const v = String(value || "").trim().toLowerCase();
  return VALUES.has(v) ? v : "";
}

/** A NEW deposit must say how it was paid; purchases and edits never block on it. */
export function pniMethodMissing({ isEdit, isPurchase, method }) {
  return !isEdit && !isPurchase && !pniMethodForForm(method);
}
