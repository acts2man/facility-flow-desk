/**
 * Payer attribution for collections child records (promise_to_pay,
 * collection_effort).
 *
 * WHY THIS EXISTS
 * collection_case is a per-RESIDENT rollup: collection_case.payer_alias_id /
 * payer_name are whoever owned the OLDEST OVERDUE invoice for that resident at
 * the time the case was created or last refreshed. Copying those onto a child
 * record invents an attribution that is frequently wrong — 49 of 179 open cases
 * involve two or more payers.
 *
 * THE RULE (mirrors what log_collection_effort already applies server-side —
 * do not reimplement that function's logic, this is the client-side equivalent
 * for the write paths that do NOT go through it):
 *   1. If a specific invoice is named, use that invoice's payer.
 *   2. Else if the case has exactly ONE distinct payer among its overdue
 *      invoices, use it.
 *   3. Else leave the payer null.
 *
 * Null is a correct, meaningful value here: it means "we do not know which
 * payer this activity belongs to". It must render as "Not attributed" — never
 * as blank space, never as "Unknown Payer", and never be silently dropped from
 * a payer-filtered list or grouping, which would understate collections
 * activity.
 */

export const NOT_ATTRIBUTED_LABEL = "Not attributed";

/** Display label for a possibly-null payer name on a PTP / effort record. */
export function payerNameLabel(payerName) {
  const trimmed = String(payerName || "").trim();
  return trimmed || NOT_ATTRIBUTED_LABEL;
}

/** True when a record carries no payer attribution. */
export function isUnattributedPayer(record) {
  return !record?.payer_alias_id && !String(record?.payer_name || "").trim();
}

/**
 * Resolve the payer to record on a child row, given an optional specific
 * invoice and the payer set for the case. Returns { payer_alias_id, payer_name }
 * with nulls when attribution is not determinable — never a guess off the case.
 *
 * @param invoice        the specific invoice this record is against, if any.
 *                       Only needs { payer_alias_id }.
 * @param aliasNameById  map of payer_alias_id → display name, used to fill
 *                       payer_name (accounting_invoice has no payer_name column).
 * @param casePayers     optional distinct payers for the case, as
 *                       [{ payer_alias_id, payer_name }]. Used only for rule 2.
 */
export function resolveChildPayer({ invoice = null, aliasNameById = {}, casePayers = [] } = {}) {
  const NONE = { payer_alias_id: null, payer_name: null };

  // Rule 1 — a specific invoice was named.
  if (invoice?.payer_alias_id) {
    const id = invoice.payer_alias_id;
    return { payer_alias_id: id, payer_name: aliasNameById[id] || null };
  }
  if (invoice) return NONE; // invoice named but itself carries no payer

  // Rule 2 — the case has exactly one distinct payer.
  const distinct = [];
  for (const p of casePayers) {
    const id = p?.payer_alias_id || null;
    const name = String(p?.payer_name || "").trim();
    if (!id && !name) continue;
    const key = id || name.toLowerCase();
    if (!distinct.some(d => (d.payer_alias_id || String(d.payer_name || "").toLowerCase()) === key)) {
      distinct.push({ payer_alias_id: id, payer_name: name || (id ? aliasNameById[id] || null : null) });
    }
  }
  if (distinct.length === 1) {
    const only = distinct[0];
    return {
      payer_alias_id: only.payer_alias_id,
      payer_name: only.payer_name || (only.payer_alias_id ? aliasNameById[only.payer_alias_id] || null : null),
    };
  }

  // Rule 3 — zero or many payers: leave it null rather than guessing.
  return NONE;
}
