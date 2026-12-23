// Private-pay move-ins: the first month's rent (owner decision 2026-12-15).
//
// Replaces the old "$500 Deposit Collected" checkbox, which blocked the wizard until
// it was ticked. Now:
//   - staff must tick that they UNDERSTAND the first month's rent (equal to the full
//     monthly rate) has to be collected before move-in (required, blocks Next);
//   - whether it was already paid, and how, is OPTIONAL and never blocks.
// The paid-how answer is kept as one Billing note on the resident at activation, so it
// can still be seen after the wizard's draft is gone. Nothing here posts a payment or
// touches an invoice: the payment itself is still recorded the usual way.

export const FIRST_MONTH_PAID_METHODS = Object.freeze([
  { value: "", label: "Not paid yet / don't know" },
  { value: "credit_card", label: "Credit card" },
  { value: "check", label: "Check" },
  { value: "ach", label: "ACH / bank transfer" },
  { value: "zelle", label: "Zelle" },
  { value: "cash", label: "Cash" },
  { value: "other", label: "Other" },
]);

const METHOD_LABEL = Object.fromEntries(FIRST_MONTH_PAID_METHODS.map((m) => [m.value, m.label]));

/** True when this activation must show the first-month card (a new private-pay move-in). */
export function needsFirstMonthAck(isPrivatePay, draft) {
  return !!isPrivatePay && draft?.activation_mode !== "existing_resident_import";
}

/** The one blocking rule: the acknowledgement box. Payment details never block. */
export function firstMonthAckMissing(isPrivatePay, draft) {
  return needsFirstMonthAck(isPrivatePay, draft) && !draft?.first_month_ack;
}

const money = (n) => {
  const v = Number(n);
  return Number.isFinite(v) && v > 0
    ? v.toLocaleString("en-US", { style: "currency", currency: "USD" })
    : null;
};

/** "$4,500.00" from the wizard's rate, or null when no rate is entered yet. */
export function firstMonthAmountText(rate) {
  return money(rate);
}

/** Clears fields that no longer apply when the method changes. */
export function firstMonthMethodPatch(method) {
  return method === "check"
    ? { first_month_paid_method: method }
    : { first_month_paid_method: method, first_month_check_number: "" };
}

/**
 * The Billing note written at activation, or null when nothing worth recording was
 * entered (no method and no note). The acknowledgement alone writes no note.
 */
export function firstMonthNoteBody(draft) {
  const method = (draft?.first_month_paid_method || "").trim();
  const note = (draft?.first_month_paid_note || "").trim();
  if (!method && !note) return null;
  const parts = ["First month's rent (activation wizard):"];
  if (method) {
    let line = `paid by ${METHOD_LABEL[method] || method}`;
    const check = (draft?.first_month_check_number || "").trim();
    if (method === "check" && check) line += ` #${check}`;
    parts.push(line + ".");
  } else {
    parts.push("not marked as paid.");
  }
  if (note) parts.push(`Note: ${note}`);
  return parts.join(" ");
}
