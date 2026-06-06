import { base44 } from "@/api/base44Client";

/**
 * syncCollectionBalanceFromInvoices(residentId)
 *
 * After a payment is posted, recompute the resident's live open-invoice
 * balance and patch every active CollectionCase row to match. If the new
 * sum is 0, also close the case (CollectionCase.status → "closed" +
 * last_activity_at = now).
 *
 * Why this is needed: CollectionCase.balance_due is denormalized and set
 * ONLY at case creation by collectionsAutomation/entry.ts:143. Subsequent
 * runs of that function update priority but never refresh balance_due
 * (see lines 158–177 of collectionsAutomation). So without this sync, a
 * posted payment leaves the case-list showing yesterday's number forever.
 * Equally important, collectionsAutomation does NOT auto-close zero-
 * balance cases — line 119 skips them when CREATING new cases for a
 * resident, but existing cases sit open until manually closed. This
 * helper handles both.
 *
 * Source of truth (matches CollectionCaseInvoiceList.jsx and the
 * FinanceReports overdue-invoices filter): AccountingInvoice rows where
 * status ∈ [open, overdue] AND balance > 0 AND invoice_type !==
 * "credit_memo". We re-derive the sum from the live invoices — never
 * delta-math from the payment amount, since a single payment can satisfy
 * or partially satisfy multiple invoices that all roll up into the case.
 *
 * Failure tolerance: every CollectionCase update is wrapped in .catch
 * so one row's failure doesn't abort the rest. Callers should also wrap
 * the whole call in try/catch so a sync failure can't take down the
 * parent payment mutation.
 *
 * Returns: { newBalance, closedCount, updatedCount } — useful for
 * caller logging / toast text.
 */
export async function syncCollectionBalanceFromInvoices(residentId) {
  if (!residentId) return { newBalance: 0, closedCount: 0, updatedCount: 0 };

  // 1. Live sum of the resident's open-invoice balances
  const invoices = await base44.entities.AccountingInvoice.filter(
    { resident_id: residentId },
    "-date",
    200,
  );
  const rawBalance = (invoices || [])
    .filter(i =>
      ["open", "overdue"].includes(i.status)
      && (i.balance || 0) > 0
      && i.invoice_type !== "credit_memo"
    )
    .reduce((s, i) => s + (i.balance || 0), 0);
  const newBalance = Math.round(rawBalance * 100) / 100;

  // 2. Every active (non-closed) CollectionCase for this resident
  const cases = await base44.entities.CollectionCase.filter({ resident_id: residentId });
  const activeCases = (cases || []).filter(c => c.status !== "closed");
  if (activeCases.length === 0) {
    return { newBalance, closedCount: 0, updatedCount: 0 };
  }

  // 3. Patch each one. Auto-close when balance hit zero.
  const nowIso = new Date().toISOString();
  let closedCount = 0;
  let updatedCount = 0;
  for (const c of activeCases) {
    const update = {
      balance_due: newBalance,
      last_activity_at: nowIso,
    };
    if (newBalance <= 0) {
      update.status = "closed";
      closedCount += 1;
    }
    try {
      await base44.entities.CollectionCase.update(c.id, update);
      updatedCount += 1;
    } catch (err) {
      console.warn(`[syncCollectionBalance] CollectionCase ${c.id} update failed: ${err?.message}`);
    }
  }

  return { newBalance, closedCount, updatedCount };
}
