import React, { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { filterAll } from "@/lib/paginatedFetch";
import { caseInvoicesToPrefill } from "@/lib/collectionsPostPayment";
import PostPaymentSplitDialog from "@/components/billing/PostPaymentSplitDialog";

/**
 * Opens the normal Post Payment screen from a collection case, with the
 * resident and the case's payer's open invoices filled in. Writes nothing
 * itself: posting is PostPaymentSplitDialog's, unchanged. `onPosted` gets the
 * posted totals so the caller can log the one payment_received effort.
 */
export default function PostPaymentFromCaseDialog({ open, onOpenChange, collectionCase, onPosted }) {
  const residentId = collectionCase?.resident_id;

  const residentQ = useQuery({
    queryKey: ["collections-post-payment-resident", residentId],
    queryFn: async () => (await base44.entities.Resident.filter({ id: residentId }))?.[0] || null,
    enabled: open && !!residentId,
  });
  const invoicesQ = useQuery({
    queryKey: ["accounting-invoices", "resident", residentId],
    queryFn: () => filterAll("AccountingInvoice", { resident_id: residentId }, "-date"),
    enabled: open && !!residentId,
  });
  const facilitiesQ = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
    enabled: open,
  });
  const payerAliasesQ = useQuery({
    queryKey: ["payer-aliases"],
    queryFn: () => base44.entities.PayerAlias.list(),
    enabled: open,
  });

  const invoices = invoicesQ.data || [];
  const facilityMap = useMemo(
    () => Object.fromEntries((facilitiesQ.data || []).map((f) => [f.id, f])),
    [facilitiesQ.data],
  );
  // Stable identity: PostPaymentSplitDialog's reset effect depends on it.
  const prefill = useMemo(
    () => caseInvoicesToPrefill(invoices, collectionCase),
    [invoices, collectionCase],
  );

  const ready = open && residentQ.isSuccess && invoicesQ.isSuccess && facilitiesQ.isSuccess && payerAliasesQ.isSuccess;
  if (!ready) return null;

  return (
    <PostPaymentSplitDialog
      open={open}
      onOpenChange={onOpenChange}
      residentId={residentId}
      resident={residentQ.data}
      invoices={invoices}
      facilityMap={facilityMap}
      payerAliases={payerAliasesQ.data || []}
      prefillInvoices={prefill.length > 0 ? prefill : null}
      onPosted={onPosted}
    />
  );
}
