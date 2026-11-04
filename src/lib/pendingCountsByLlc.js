// Pending-coding counts per LLC for the Expense Coding landing list. Counts
// only: no bank_transaction rows ever cross the wire.
//
// First choice is ONE grouped request (PostgREST aggregate:
// select=llc_id,count()). PostgREST refuses aggregates unless the project
// enables them (db_aggregates_enabled; off on 2026-10-31), so when that request
// errors we fall back to one head-only count per LLC (count: exact, head:
// true, no body), all sent at once. Both paths return the same numbers.
// Enabling the grouped path needs either the API setting or an RPC/view; both
// are outside this UI-only change.

import { base44 } from "@/api/base44Client";

/**
 * @param {string[]} llcCodes  canonical llc_id values (e.g. "LLC-0012")
 * @param {object}   baseQuery the queue's own filter, e.g.
 *   { status: "pending_coding", direction: { $ne: "credit" } }
 * @returns {Promise<{ counts: Map<string, number>, grouped: boolean }>}
 */
export async function pendingCountsByLlc(llcCodes, baseQuery) {
  const entity = base44.entities?.BankTransaction;
  if (!entity) return { counts: new Map(), grouped: false };

  if (typeof entity.filterColumns === "function") {
    try {
      const rows = await entity.filterColumns("llc_id,count()", baseQuery);
      if (Array.isArray(rows) && rows.every((r) => r && "count" in r)) {
        const counts = new Map();
        for (const r of rows) {
          if (r.llc_id) counts.set(r.llc_id, (counts.get(r.llc_id) || 0) + Number(r.count || 0));
        }
        return { counts, grouped: true };
      }
    } catch {
      // Aggregates disabled on this project → head-only counts below.
    }
  }

  const codes = Array.from(new Set((llcCodes || []).filter(Boolean)));
  const values = await Promise.all(codes.map((code) => entity.count({ ...baseQuery, llc_id: code })));
  return { counts: new Map(codes.map((code, i) => [code, Number(values[i] || 0)])), grouped: false };
}

/**
 * Rows for the landing list: LLCs with at least one pending row, biggest
 * first, plus an "unassigned" remainder when the per-LLC counts don't add up
 * to the queue total (rows whose llc_id matches no LLC). The remainder keeps
 * the list's total equal to the page header's total.
 */
export function buildLlcCountRows(llcs, counts, total) {
  const rows = [];
  let sum = 0;
  for (const l of llcs || []) {
    const code = l.llc_id;
    const n = code ? counts.get(code) || 0 : 0;
    if (n > 0) {
      rows.push({ llc: l, code, count: n });
      sum += n;
    }
  }
  rows.sort((a, b) => b.count - a.count || String(a.code).localeCompare(String(b.code)));
  const remainder = Number.isFinite(total) ? Math.max(0, total - sum) : 0;
  return { rows, sum, remainder };
}
