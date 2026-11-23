// The only call sites for the limited invoice view. Rules and query keys live
// in invoiceOperational.js; this file just reads.
//
// Each read falls back to the base table while the relation is missing, for
// the same reason billingProfileOperationalApi.js does: Netlify publishes the
// frontend and Supabase applies migrations on the same merge, in no
// guaranteed order (CLAUDE.md section 11). The fallback is self-healing --
// once the migration lands the view exists, and from then on the base table
// is gated so an IT seat gets [] rather than a throw.
import { base44 } from "@/api/base44Client";
import { isMissingRelationError } from "@/lib/billingProfileOperational";

export async function fetchQueuedOperationalInvoices() {
  try {
    return await base44.entities.AccountingInvoiceOperational.filter({
      delivery_status: "queued",
    });
  } catch (error) {
    if (!isMissingRelationError(error)) throw error;
    return base44.entities.AccountingInvoice.filter({ delivery_status: "queued" });
  }
}

export async function fetchQueuedOperationalInvoicesSorted(sort, limit) {
  try {
    return await base44.entities.AccountingInvoiceOperational.filter(
      { delivery_status: "queued" },
      sort,
      limit,
    );
  } catch (error) {
    if (!isMissingRelationError(error)) throw error;
    return base44.entities.AccountingInvoice.filter({ delivery_status: "queued" }, sort, limit);
  }
}

export async function fetchOperationalInvoicesByIds(ids) {
  const list = Array.isArray(ids) ? ids : [];
  if (list.length === 0) return [];
  try {
    return await base44.entities.AccountingInvoiceOperational.filter(
      { id: { $in: list } },
      null,
      list.length,
    );
  } catch (error) {
    if (!isMissingRelationError(error)) throw error;
    return base44.entities.AccountingInvoice.filter({ id: { $in: list } }, null, list.length);
  }
}
