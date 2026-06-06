import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

/**
 * Validates a BankTransaction's pending allocations and codes the transaction.
 *
 * Two guards:
 *   1. Sum guard: TransactionAllocation amounts must sum to BankTransaction amount
 *      (within 0.01 floating-point tolerance).
 *   2. Cross-LLC guard: every TransactionAllocation.facility_id must belong to the
 *      same LLC as the parent BankTransaction's BankAccount. CLAUDE.md §3 rule 3:
 *      LLC.llc_id (canonical custom code) is the source of truth.
 *
 * llc_id format normalization:
 *   BankAccount records created before A.1.5 may store the LLC entity id
 *   (e.g. "69cb00a904e901d3cb124544") in their llc_id field, while Facility
 *   records consistently store the canonical custom code (e.g. "LLC-0001").
 *   A direct string comparison would reject valid same-LLC pairs as a
 *   cross-LLC violation. Both sides are now resolved to the canonical
 *   custom code via an in-flight LLC lookup (cached per invocation) before
 *   comparison. Bug repro: PR #37 was the same root cause class on the
 *   reconciliation page; this PR closes it on the save/code path. Backfill
 *   of legacy BankAccount.llc_id values is FU-15 (separate PR).
 *
 * On success: marks BankTransaction status='coded' + audit trail (coded_at,
 * coded_by_user_id) and returns 200.
 * On failure: returns 422 with a structured error body the UI can surface.
 *
 * Input:  { bank_transaction_id }
 * Output: { success, transaction_id, total_allocated, transaction_amount,
 *           allocation_count, coded_at, coded_by_user_id }
 *
 * NOTE on relaxation: cardholder receipts piggyback on this guard. Per FU-10,
 * one cardholder maps to exactly one LLC, so a cardholder's facility_ids must
 * already live within that LLC. If a future cross-LLC cardholder is ever
 * introduced, the relaxation point is the bank-account-LLC vs facility-LLC
 * comparison below — special-case BankAccount kinds rather than dropping the
 * guard wholesale.
 */

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { bank_transaction_id } = await req.json();

    if (!bank_transaction_id) {
      return Response.json({ error: 'bank_transaction_id required' }, { status: 400 });
    }

    // Fetch the bank transaction
    const transaction = await base44.entities.BankTransaction.filter({ id: bank_transaction_id }).then(r => r[0]);

    if (!transaction) {
      return Response.json({ error: 'BankTransaction not found' }, { status: 404 });
    }

    // Fetch all allocations for this transaction
    const allocations = await base44.entities.TransactionAllocation.filter({
      bank_transaction_id: bank_transaction_id,
    });

    if (allocations.length === 0) {
      return Response.json(
        { error: 'No allocations to validate', transaction_id: bank_transaction_id },
        { status: 422 }
      );
    }

    // Guard 1: Sum must match transaction amount within floating-point tolerance.
    const totalAllocated = allocations.reduce((sum, a) => sum + (a.amount || 0), 0);
    const transactionAmount = transaction.amount;

    if (Math.abs(totalAllocated - Math.abs(transactionAmount)) > 0.01) {
      return Response.json(
        {
          error: 'Allocation mismatch',
          details: `Sum of allocations (${totalAllocated}) does not match transaction amount (${Math.abs(transactionAmount)})`,
          transaction_amount: transactionAmount,
          total_allocated: totalAllocated,
          difference: Math.abs(transactionAmount) - totalAllocated,
        },
        { status: 422 }
      );
    }

    // Guard 2: Cross-LLC. Every allocation's facility must belong to the same
    // LLC as the parent BankAccount. Both sides are normalized to the canonical
    // LLC code before comparison so legacy entity-id values on BankAccount
    // don't false-positive a same-LLC pair.
    if (!transaction.bank_account_id) {
      return Response.json(
        { error: 'Cross-LLC guard cannot run: transaction has no bank_account_id' },
        { status: 422 }
      );
    }

    const bankAccount = await base44.entities.BankAccount.filter({ id: transaction.bank_account_id }).then(r => r[0]);
    if (!bankAccount) {
      return Response.json(
        { error: 'BankAccount not found for this transaction', bank_account_id: transaction.bank_account_id },
        { status: 422 }
      );
    }
    const bankAccountLlcIdRaw = bankAccount.llc_id;
    if (!bankAccountLlcIdRaw) {
      return Response.json(
        { error: 'BankAccount has no llc_id; cannot enforce cross-LLC guard', bank_account_id: bankAccount.id },
        { status: 422 }
      );
    }

    // Build a per-invocation LLC normalization cache. Resolves either an
    // entity id ("69cb00a9...") or a canonical code ("LLC-0001") to the
    // canonical code. Returns the raw value unchanged if no matching LLC
    // record exists (the comparison will then surface the orphan via
    // mismatch detail without crashing).
    const llcCache = new Map();      // key: raw value → canonical code (or original if unresolved)
    const llcLookup = new Map();     // key: id or canonical code → LLC record (for richer error reporting)
    let llcsLoaded = false;
    async function loadAllLlcs() {
      if (llcsLoaded) return;
      const all = await base44.entities.LLC.list('', 1000);
      for (const l of all) {
        if (l.id) llcLookup.set(l.id, l);
        if (l.llc_id) llcLookup.set(l.llc_id, l);
      }
      llcsLoaded = true;
    }
    async function normalizeLlcId(raw) {
      if (raw === null || raw === undefined || raw === '') return null;
      if (llcCache.has(raw)) return llcCache.get(raw);
      await loadAllLlcs();
      const llc = llcLookup.get(raw);
      const canonical = llc?.llc_id || raw; // fallback: leave raw if unresolved
      llcCache.set(raw, canonical);
      return canonical;
    }

    const bankAccountLlcCanonical = await normalizeLlcId(bankAccountLlcIdRaw);

    const facilityIds = Array.from(new Set(allocations.map(a => a.facility_id).filter(Boolean)));
    const facilityRecords = await Promise.all(
      facilityIds.map(id => base44.entities.Facility.filter({ id }).then(r => r[0]))
    );
    const facilityMap = {};
    for (const f of facilityRecords) {
      if (f) facilityMap[f.id] = f;
    }

    const mismatches = [];
    for (const alloc of allocations) {
      if (!alloc.facility_id) {
        mismatches.push({
          allocation_id: alloc.id,
          reason: 'Allocation has no facility_id',
        });
        continue;
      }
      const facility = facilityMap[alloc.facility_id];
      if (!facility) {
        mismatches.push({
          allocation_id: alloc.id,
          facility_id: alloc.facility_id,
          reason: 'Facility not found',
        });
        continue;
      }
      const facilityLlcRaw = facility.llc_id;
      const facilityLlcCanonical = await normalizeLlcId(facilityLlcRaw);
      if (facilityLlcCanonical !== bankAccountLlcCanonical) {
        mismatches.push({
          allocation_id: alloc.id,
          facility_id: alloc.facility_id,
          facility_name: facility.name,
          // Both raw and canonical reported so future debugging is one glance, not a query.
          facility_llc_id_raw: facilityLlcRaw,
          facility_llc_id_canonical: facilityLlcCanonical,
          bank_account_llc_id_raw: bankAccountLlcIdRaw,
          bank_account_llc_id_canonical: bankAccountLlcCanonical,
          reason: 'Facility belongs to a different LLC than the bank account',
        });
      }
    }

    if (mismatches.length > 0) {
      return Response.json(
        {
          error: 'Cross-LLC allocation rejected',
          details: 'One or more allocations target a facility outside the bank account’s LLC.',
          bank_account_llc_id_raw: bankAccountLlcIdRaw,
          bank_account_llc_id_canonical: bankAccountLlcCanonical,
          mismatches,
        },
        { status: 422 }
      );
    }

    // Both guards passed — mark the transaction coded with audit trail.
    const now = new Date().toISOString();
    await base44.entities.BankTransaction.update(bank_transaction_id, {
      status: 'coded',
      coded_at: now,
      coded_by_user_id: user.id,
    });

    return Response.json({
      success: true,
      transaction_id: bank_transaction_id,
      transaction_amount: transactionAmount,
      total_allocated: totalAllocated,
      allocation_count: allocations.length,
      coded_at: now,
      coded_by_user_id: user.id,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
