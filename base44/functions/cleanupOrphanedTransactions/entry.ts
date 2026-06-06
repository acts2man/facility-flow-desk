/**
 * cleanupOrphanedTransactions — admin-only one-shot
 *
 * Hard-deletes phantom AccountingInvoice rows that accumulate from test
 * activity: soft-deleted/voided invoices with zero amount and no resident
 * linkage (or a dangling resident_id pointing at a non-existent resident).
 *
 * Filters (ALL must hold for a row to qualify):
 *   - status IN ('void', 'voided', 'deleted')   ← entity enum is 'void';
 *     'voided'/'deleted' tolerated for schema drift
 *   - total/subtotal/amount/balance is null OR 0   ← any populated money
 *     value disqualifies the row (safety)
 *   - resident_id is null/empty OR points at a resident that does not
 *     exist anymore (orphan)
 *
 * Payload: { dry_run?: boolean }   (defaults to true)
 *
 * dry_run=true  → returns { dry_run, matched_count, matched_ids[], sample[] }
 *                 with no writes.
 * dry_run=false → hard-deletes each matched row via
 *                 base44.asServiceRole.entities.AccountingInvoice.delete(id).
 *                 Per-row failures are caught and reported; the loop
 *                 continues for the remaining rows.
 *
 * Reusable: re-run any time test data accumulates.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const TERMINAL_STATUSES = new Set(['void', 'voided', 'deleted']);

function isZeroOrNullMoney(v) {
  if (v === null || v === undefined) return true;
  if (typeof v === 'number') return v === 0;
  if (typeof v === 'string') {
    const trimmed = v.trim();
    if (trimmed === '') return true;
    const n = Number(trimmed);
    return Number.isFinite(n) && n === 0;
  }
  return false;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch(() => null);
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (user.role !== 'admin') {
      return Response.json({ error: 'Forbidden: admin only' }, { status: 403 });
    }

    let body = {};
    try { body = await req.json(); } catch { body = {}; }
    const dryRun = body?.dry_run !== false; // default true

    console.log(`[cleanupOrphanedTransactions] start (dry_run=${dryRun}) by ${user.email}`);

    // Pull invoices in the candidate statuses. Filter handles canonical 'void';
    // we also accept 'voided'/'deleted' separately to be robust against drift.
    const candidatesRaw = await Promise.all(
      Array.from(TERMINAL_STATUSES).map(s =>
        base44.asServiceRole.entities.AccountingInvoice.filter({ status: s }).catch(err => {
          console.warn(`[cleanupOrphanedTransactions] filter(status=${s}) failed: ${err.message}`);
          return [];
        }),
      ),
    );
    const seenIds = new Set();
    const candidates = [];
    for (const arr of candidatesRaw) {
      for (const inv of (arr || [])) {
        if (inv?.id && !seenIds.has(inv.id)) {
          seenIds.add(inv.id);
          candidates.push(inv);
        }
      }
    }
    console.log(`[cleanupOrphanedTransactions] candidate rows (terminal status): ${candidates.length}`);

    // Resolve all referenced resident_ids in one pass to detect orphans.
    const referencedResidentIds = [
      ...new Set(candidates.map(c => c.resident_id).filter(id => typeof id === 'string' && id.length > 0)),
    ];
    const existingResidentIds = new Set();
    if (referencedResidentIds.length > 0) {
      try {
        const residents = await base44.asServiceRole.entities.Resident.filter({ id: { $in: referencedResidentIds } });
        for (const r of (residents || [])) existingResidentIds.add(r.id);
      } catch (err) {
        console.warn(`[cleanupOrphanedTransactions] Resident lookup failed: ${err.message}`);
      }
    }

    const matched = [];
    for (const inv of candidates) {
      // Money guard: every money-like field must be zero/null.
      const moneyZero =
        isZeroOrNullMoney(inv.amount) &&
        isZeroOrNullMoney(inv.total) &&
        isZeroOrNullMoney(inv.subtotal) &&
        isZeroOrNullMoney(inv.balance) &&
        isZeroOrNullMoney(inv.amount_paid);
      if (!moneyZero) continue;

      // Resident guard: null/empty OR points at a missing resident.
      const ridIsEmpty = !inv.resident_id || (typeof inv.resident_id === 'string' && inv.resident_id.trim() === '');
      const ridIsOrphan = !ridIsEmpty && !existingResidentIds.has(inv.resident_id);
      if (!ridIsEmpty && !ridIsOrphan) continue;

      matched.push(inv);
    }

    console.log(`[cleanupOrphanedTransactions] matched after safety filters: ${matched.length}`);

    if (dryRun) {
      return Response.json({
        dry_run: true,
        matched_count: matched.length,
        matched_ids: matched.map(m => m.id),
        sample: matched.slice(0, 10).map(m => ({
          id: m.id,
          number: m.number || null,
          status: m.status,
          total: m.total ?? null,
          amount: m.amount ?? null,
          balance: m.balance ?? null,
          resident_id: m.resident_id || null,
          resident_orphan: !!(m.resident_id && !existingResidentIds.has(m.resident_id)),
          date: m.date || null,
          created_date: m.created_date || null,
        })),
      });
    }

    // Hard-delete pass. Each delete wrapped so a single failure doesn't abort.
    const deletedIds = [];
    const failures = [];
    for (const inv of matched) {
      try {
        await base44.asServiceRole.entities.AccountingInvoice.delete(inv.id);
        deletedIds.push(inv.id);
      } catch (err) {
        console.error(`[cleanupOrphanedTransactions] delete failed for ${inv.id}: ${err.message}`);
        failures.push({ id: inv.id, error: err.message });
      }
    }

    console.log(`[cleanupOrphanedTransactions] done: deleted=${deletedIds.length} failed=${failures.length}`);

    return Response.json({
      dry_run: false,
      deleted_count: deletedIds.length,
      deleted_ids: deletedIds,
      failure_count: failures.length,
      failures,
    });
  } catch (error) {
    console.error(`[cleanupOrphanedTransactions] FATAL: ${error.message}`);
    return Response.json({ error: error.message }, { status: 500 });
  }
});
