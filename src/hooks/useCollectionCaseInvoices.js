import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";

/**
 * Shared access to `get_collection_case_invoices(p_case_id, p_scope)`.
 *
 * Both the case-detail header (which needs the distinct payers involved in the
 * case) and the Invoices tab list read through this hook. Because they use the
 * same React Query key, two subscribers to the same (caseId, scope) pair share
 * ONE cache entry and ONE request — the header does not issue a second RPC
 * call. The Invoices tab defaults to 'in_collections', which is exactly the
 * scope the header needs, so in the common case the header is pure cache reuse.
 *
 * The RPC — not the client — decides which invoices constitute the case (payer
 * net terms + grace period, unpaid, not void, not on collections hold). Do not
 * reimplement that predicate here.
 *
 * The key stays prefixed "accounting-invoices" so the existing invalidation
 * from the payment / credit-memo dialogs refreshes every consumer.
 */
export function collectionCaseInvoicesQueryKey(caseId, scope) {
  return ["accounting-invoices", "collection-case-invoices", caseId, scope];
}

export function useCollectionCaseInvoices(caseId, scope = "in_collections") {
  return useQuery({
    queryKey: collectionCaseInvoicesQueryKey(caseId, scope),
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_collection_case_invoices", {
        p_case_id: caseId,
        p_scope: scope,
      });
      if (error) throw error;
      return data || [];
    },
    enabled: !!caseId,
    staleTime: 30_000,
  });
}

/**
 * Distinct payers across a set of RPC rows, in display order.
 *
 * A collection_case is a per-RESIDENT rollup: `collection_case.payer_name` /
 * `payer_alias_id` are copied from whichever invoice was the oldest overdue one
 * when the case was created or last refreshed, so they are NOT the case's only
 * payer. A resident can easily have a Private Pay invoice and a Kaiser invoice
 * both overdue inside one case. Deriving the real payer set from the invoice
 * rows is the only honest way to show it.
 *
 * Deduped on payer_alias_id where present (two aliases can share a display
 * name), falling back to the trimmed name.
 */
export function distinctPayerNames(rows = []) {
  const byKey = new Map();
  for (const row of rows) {
    const name = String(row?.payer_name || "").trim();
    if (!name) continue;
    const key = row.payer_alias_id || name.toLowerCase();
    if (!byKey.has(key)) byKey.set(key, name);
  }
  return Array.from(byKey.values()).sort((a, b) => a.localeCompare(b));
}
