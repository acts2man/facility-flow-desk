import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { cascadeParentIds, groupCascadeChildren } from "@/lib/paymentCascade";

/**
 * usePaymentCascade — resolve both ends of a cascaded payment for a list of rows.
 *
 * A payments list shows a mixture: rows posted by hand, and rows
 * `cascade_payment_to_oldest()` created when a payment exceeded its invoice.
 * Two things are then missing from the list itself:
 *
 *   the PARENT of a cascaded row — it may sit on an invoice that is not in the
 *   list at all, or beyond whatever limit the list was fetched with;
 *   the CHILDREN of a parent row — a payment can only say where its remainder
 *   went if the rows it produced are known.
 *
 * Both are fetched here, straight from `accounting_payment`, so a screen never
 * has to guess from what it happens to have loaded. Soft-deleted rows are
 * excluded on both sides: a voided cascade row is not money that went anywhere.
 *
 * The children query is keyed on the ids passed in, so it re-runs when the
 * caller's list changes and is skipped entirely for a list with no payments.
 */
export function usePaymentCascade(payments = []) {
  const paymentIds = useMemo(
    () => Array.from(new Set((payments || []).map((p) => p?.id).filter(Boolean))).sort(),
    [payments]
  );
  const parentIds = useMemo(() => cascadeParentIds(payments).sort(), [payments]);

  // Parents that are not already in the caller's list.
  const missingParentIds = useMemo(() => {
    const have = new Set(paymentIds);
    return parentIds.filter((id) => !have.has(id));
  }, [parentIds, paymentIds]);

  const parentsQuery = useQuery({
    queryKey: ["payment-cascade", "parents", missingParentIds.join(",")],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("accounting_payment")
        .select("id, amount, payment_date, method, reference_number, invoice_id, resident_id, notes")
        .in("id", missingParentIds);
      if (error) throw error;
      return data || [];
    },
    enabled: missingParentIds.length > 0,
    staleTime: 5 * 60 * 1000,
  });

  const childrenQuery = useQuery({
    queryKey: ["payment-cascade", "children", paymentIds.join(",")],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("accounting_payment")
        .select("id, amount, payment_date, invoice_id, resident_id, cascaded_from_payment_id, is_soft_deleted")
        .in("cascaded_from_payment_id", paymentIds);
      if (error) throw error;
      return (data || []).filter((r) => !r.is_soft_deleted);
    },
    enabled: paymentIds.length > 0,
    staleTime: 60_000,
  });

  const parentById = useMemo(() => {
    const map = {};
    // Rows already on screen are the cheapest source; the fetch fills the gaps.
    for (const p of payments || []) if (p?.id) map[p.id] = p;
    for (const p of parentsQuery.data || []) map[p.id] = p;
    return map;
  }, [payments, parentsQuery.data]);

  const childrenByParentId = useMemo(
    () => groupCascadeChildren(childrenQuery.data || []),
    [childrenQuery.data]
  );

  // Invoice numbers for every invoice either end of a cascade touches, so a row
  // can name the invoice the money moved to or from instead of a uuid.
  const invoiceIds = useMemo(() => {
    const ids = new Set();
    for (const id of parentIds) {
      const inv = parentById[id]?.invoice_id;
      if (inv) ids.add(inv);
    }
    for (const list of Object.values(childrenByParentId)) {
      for (const c of list) if (c.invoice_id) ids.add(c.invoice_id);
    }
    return Array.from(ids).sort();
  }, [parentIds, parentById, childrenByParentId]);

  const invoicesQuery = useQuery({
    queryKey: ["payment-cascade", "invoices", invoiceIds.join(",")],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("accounting_invoice")
        .select("id, number, period_start, period_end")
        .in("id", invoiceIds);
      if (error) throw error;
      return data || [];
    },
    enabled: invoiceIds.length > 0,
    staleTime: 5 * 60 * 1000,
  });

  const invoiceById = useMemo(
    () => Object.fromEntries((invoicesQuery.data || []).map((i) => [i.id, i])),
    [invoicesQuery.data]
  );

  return { parentById, childrenByParentId, invoiceById };
}
