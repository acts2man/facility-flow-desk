/**
 * Collections queue -> Post Payment (owner rule, old "Promise to Pay Error" chat).
 *
 * The collector works from the queue. When a payer pays, "Payment received"
 * opens the normal Post Payment screen with the resident and the case's payer
 * already filled in. After the payment posts, ONE payment_received effort is
 * logged for the posted amount, so the collector keeps credit and there is one
 * effort per payment. The posting trigger (payment_clears_collections_queue)
 * writes no effort, so nothing is counted twice. Pure helpers; no I/O.
 */

const CLOSED_STATUSES = new Set(["paid", "void", "voided", "credit_memo", "write_off"]);

/**
 * The invoices Post Payment should pre-allocate for a collection case: the
 * resident's open invoices with a balance, for the case's payer when the case
 * has one, oldest first. With no payer on the case every open invoice is
 * offered (the collector chooses). Credit memos and write-offs never.
 */
export function caseInvoicesToPrefill(invoices = [], collectionCase = {}) {
  const payer = collectionCase?.payer_alias_id || null;
  const llc = collectionCase?.llc_id || null;
  return (invoices || [])
    .filter((inv) => inv && !inv.is_soft_deleted)
    .filter((inv) => !CLOSED_STATUSES.has(inv.status))
    .filter((inv) => inv.invoice_type !== "credit_memo" && inv.invoice_type !== "write_off")
    .filter((inv) => Number(inv.balance) > 0)
    .filter((inv) => !payer || inv.payer_alias_id === payer)
    .filter((inv) => !llc || !inv.llc_id || inv.llc_id === llc)
    .sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
}

/** Post Payment's method values -> the Log Contact payment method values. */
export function effortMethodFromPostMethod(method) {
  switch (method) {
    case "check": return "check";
    case "ach":
    case "wire": return "ach";
    case "credit_card": return "card";
    case "cash":
    case "cash_check_undeposited": return "cash";
    default: return "";
  }
}

/**
 * What the effort records once Post Payment succeeded. The amount is what was
 * actually posted for the resident (applied to invoices + held on account);
 * a PNI carve-out is not a collection.
 */
export function effortFromPostedPayment(res = {}) {
  const amount = Math.round(((Number(res.appliedTotal) || 0) + (Number(res.heldTotal) || 0)) * 100) / 100;
  return {
    amount_collected: amount > 0 ? String(amount.toFixed(2)) : "",
    payment_method: effortMethodFromPostMethod(res.method),
    payment_reference: res.referenceNumber || "",
    posted_in_crm: amount > 0,
  };
}
