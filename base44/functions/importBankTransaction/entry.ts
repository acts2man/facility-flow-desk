import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

/**
 * importBankTransaction — single ingestion path for every source.
 *
 * Used by:
 *   - promoteFeedTransaction (Plaid feed → BankTransaction)
 *   - CSV import wizard (B.2, future)
 *   - Manual single-row entry (B.3, future)
 *   - Plaid (Phase 1.3, future — thin adapter onto this function)
 *
 * Responsibilities:
 *   1. Normalize input (sign convention: positive = inflow, negative = outflow).
 *   2. Resolve canonical llc_id from BankAccount.llc_id (CLAUDE.md §3 rule 3).
 *   3. Dedupe via stable fingerprint:
 *        (bank_account_id, transaction_date, amount, normalized(description), external_id)
 *      Returns the existing BankTransaction id when a duplicate is detected.
 *   4. (Placeholder) Period-lock guard. No-op today; the period lock entity
 *      isn't built yet. The check goes inside this function once it exists,
 *      so every ingestion path inherits enforcement automatically.
 *   5. Create BankTransaction with status='pending_coding'.
 *   6. Best-effort autoCodeTransaction call after create (per Phase B
 *      decision #4). Failure does not fail the import; status remains
 *      'pending_coding' until the user codes manually.
 *
 * Input contract:
 *   {
 *     bank_account_id: string                  (required)
 *     transaction_date: string (YYYY-MM-DD)    (required)
 *     amount: number                           (required, signed)
 *     description: string                      (required)
 *     vendor_name?: string                     (optional)
 *     external_id?: string                     (optional, e.g. plaid_transaction_id)
 *     run_auto_code?: boolean                  (default true)
 *   }
 *
 * Output:
 *   200 { success: true, transaction_id, duplicate: boolean,
 *         auto_code_attempted: boolean, auto_code_method: string|null }
 *   400/422/500 with { error, details? } on failure.
 */

function normalizeDescription(s: string): string {
  if (!s) return '';
  return s.toLowerCase().replace(/\s+/g, ' ').trim();
}

function deriveStatementMonth(date: string): string | null {
  return typeof date === 'string' && date.length >= 7 ? date.substring(0, 7) : null;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const payload = await req.json();
    const {
      bank_account_id,
      transaction_date,
      amount,
      description,
      vendor_name,
      external_id,
      check_number,
      run_auto_code = true,
    } = payload || {};

    // ── Input validation ──────────────────────────────────────────────────
    if (!bank_account_id) return Response.json({ error: 'bank_account_id required' }, { status: 400 });
    if (!transaction_date) return Response.json({ error: 'transaction_date required' }, { status: 400 });
    if (typeof amount !== 'number' || !Number.isFinite(amount)) {
      return Response.json({ error: 'amount required and must be a finite number' }, { status: 400 });
    }
    if (!description || typeof description !== 'string') {
      return Response.json({ error: 'description required' }, { status: 400 });
    }

    // ── Resolve BankAccount → canonical llc_id ────────────────────────────
    const bankAccountRows = await base44.asServiceRole.entities.BankAccount.filter({ id: bank_account_id });
    const bankAccount = bankAccountRows?.[0];
    if (!bankAccount) {
      return Response.json({ error: 'BankAccount not found', bank_account_id }, { status: 404 });
    }
    const llc_id = bankAccount.llc_id;
    if (!llc_id) {
      return Response.json(
        { error: 'BankAccount has no llc_id; cannot import transactions for it', bank_account_id },
        { status: 422 }
      );
    }

    // ── Period-lock guard (placeholder) ───────────────────────────────────
    // TODO: Once the period-lock entity ships (MVP plan D, deferred to before
    // first month-end), look up an active lock covering transaction_date for
    // this bank_account_id (or its llc_id) and reject with status 423 +
    // { error: 'period_locked', period_id }. Every ingestion path inherits
    // this guard automatically because they all funnel through here.

    // ── Dedup via stable fingerprint ──────────────────────────────────────
    // Fingerprint conceptually: (bank_account_id, transaction_date, amount,
    // normalized(description), external_id_or_null).
    // We query by the structurally-indexed fields and compare description
    // in-memory (filter doesn't accept derived/normalized comparisons).
    const dedupQuery: Record<string, unknown> = {
      bank_account_id,
      transaction_date,
      amount,
    };
    if (external_id) {
      dedupQuery.external_id = external_id;
    }
    const candidates = await base44.asServiceRole.entities.BankTransaction.filter(dedupQuery);
    const normalizedInputDesc = normalizeDescription(description);
    const duplicate = candidates.find((row: any) => {
      // If both sides have external_id and they match, treat as duplicate.
      if (external_id && row.external_id && external_id === row.external_id) return true;
      // Otherwise require description match too.
      return normalizeDescription(row.description || '') === normalizedInputDesc;
    });

    if (duplicate) {
      return Response.json({
        success: true,
        duplicate: true,
        transaction_id: duplicate.id,
        auto_code_attempted: false,
        auto_code_method: null,
        message: 'Existing BankTransaction matched by fingerprint',
      });
    }

    // ── Create BankTransaction ────────────────────────────────────────────
    const created = await base44.asServiceRole.entities.BankTransaction.create({
      llc_id,
      bank_account_id,
      amount,                                          // signed: + inflow / − outflow
      transaction_date,
      description,
      vendor_name: vendor_name || null,
      external_id: external_id || null,
      check_number: typeof check_number === "string" && check_number.trim() ? check_number.trim() : null,
      status: 'pending_coding',
      reconciled: false,
      statement_month: deriveStatementMonth(transaction_date),
      facility_id: null,
      receipt_url: null,
      card_last_four: null,
      notified_at: null,
      created_at: new Date().toISOString(),
      created_by_user_id: user.email,
    });

    // ── Best-effort autoCodeTransaction ──────────────────────────────────
    // Per Phase B decision #4: success → allocations created (status flip
    // happens later when user picks facility, since autoCodeTransaction
    // intentionally does NOT set facility per FU-10).
    // Failure: silently swallowed — status stays 'pending_coding'.
    let autoCodeAttempted = false;
    let autoCodeMethod: string | null = null;
    if (run_auto_code) {
      autoCodeAttempted = true;
      try {
        const acRes = await base44.asServiceRole.functions.invoke('autoCodeTransaction', {
          bank_transaction_id: created.id,
        });
        const acData = acRes?.data ?? acRes;
        autoCodeMethod = acData?.method || null;
      } catch (_err) {
        // Best-effort. Do not fail the import on auto-code failure.
        autoCodeMethod = null;
      }
    }

    return Response.json({
      success: true,
      duplicate: false,
      transaction_id: created.id,
      auto_code_attempted: autoCodeAttempted,
      auto_code_method: autoCodeMethod,
    });
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 500 });
  }
});
