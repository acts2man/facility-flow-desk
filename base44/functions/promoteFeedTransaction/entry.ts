import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

/**
 * promoteFeedTransaction — thin adapter that promotes a BankFeedTransaction
 * (Plaid sync output) into a BankTransaction by delegating to
 * importBankTransaction.
 *
 * Sign convention: BankFeedTransaction.amount is currently stored as the
 * absolute value with direction encoded in transaction_type
 * ('debit' = money leaving = outflow, 'credit' = money in = inflow).
 * The unified pipeline uses signed amounts (+ inflow / − outflow), so this
 * adapter applies the sign before delegating.
 *
 * Idempotent: if the BankFeedTransaction is already marked matched, returns
 * a skip response without re-creating.
 */

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const { feed_transaction_id } = await req.json();
    if (!feed_transaction_id) {
      return Response.json({ error: 'Missing feed_transaction_id' }, { status: 400 });
    }

    const feedRecords = await base44.asServiceRole.entities.BankFeedTransaction.filter({ id: feed_transaction_id });
    if (!feedRecords.length) {
      return Response.json({ error: 'BankFeedTransaction not found' }, { status: 404 });
    }
    const feed = feedRecords[0];

    if (feed.matched) {
      return Response.json({ skipped: true, reason: 'Already matched', feed_transaction_id });
    }

    // Apply sign convention. The 'transfer' type does not carry direction
    // information; preserve whatever sign the source put on the amount.
    const absAmount = Math.abs(feed.amount);
    let signedAmount: number;
    if (feed.transaction_type === 'debit') {
      signedAmount = -absAmount;
    } else if (feed.transaction_type === 'credit') {
      signedAmount = absAmount;
    } else {
      // 'transfer' or unknown — pass through as-is.
      signedAmount = feed.amount;
    }

    // Delegate to the unified importer. It handles dedup, llc_id resolution,
    // status, statement_month, and the best-effort autoCodeTransaction call.
    const importRes = await base44.asServiceRole.functions.invoke('importBankTransaction', {
      bank_account_id: feed.bank_account_id,
      transaction_date: feed.transaction_date,
      amount: signedAmount,
      description: feed.description,
      vendor_name: feed.vendor_name || null,
      external_id: feed.plaid_transaction_id || null,
    });
    const importData = importRes?.data ?? importRes;

    if (!importData?.success) {
      return Response.json(
        {
          error: 'importBankTransaction failed',
          details: importData?.error || null,
          feed_transaction_id,
        },
        { status: 502 }
      );
    }

    // Mark the feed row matched so we don't re-promote on the next sync.
    await base44.asServiceRole.entities.BankFeedTransaction.update(feed_transaction_id, {
      matched: true,
    });

    return Response.json({
      success: true,
      feed_transaction_id,
      bank_transaction_id: importData.transaction_id,
      duplicate: !!importData.duplicate,
    });
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 500 });
  }
});
