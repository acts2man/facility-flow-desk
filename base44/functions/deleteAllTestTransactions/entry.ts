import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

/**
 * deleteAllTestTransactions
 * Admin-only utility to permanently delete all BankTransaction records.
 *
 * Body: { confirmed: true }
 *
 * If confirmed is not exactly true, returns the count only — no deletion occurs.
 * If confirmed is true, deletes all records and returns the count deleted.
 */

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    // Admin only
    const user = await base44.auth.me();
    if (!user || user.role !== 'admin') {
      return Response.json({ error: 'Admin access required' }, { status: 403 });
    }

    const body = await req.json();
    const confirmed = body?.confirmed === true;

    // Fetch all records (paginate in batches of 500)
    let allRecords = [];
    let page = 0;
    const batchSize = 500;

    while (true) {
      const batch = await base44.asServiceRole.entities.BankTransaction.list(undefined, batchSize, page * batchSize);
      if (!batch || batch.length === 0) break;
      allRecords = allRecords.concat(batch);
      if (batch.length < batchSize) break;
      page++;
    }

    const count = allRecords.length;
    console.log(`[deleteAllTestTransactions] Found ${count} BankTransaction records`);

    if (!confirmed) {
      return Response.json({
        count,
        message: `Found ${count} BankTransaction record(s). Pass confirmed: true to permanently delete all of them.`,
        deleted: false,
      });
    }

    // Delete all records in parallel chunks of 20
    const CHUNK = 20;
    let deleted = 0;
    for (let i = 0; i < allRecords.length; i += CHUNK) {
      const chunk = allRecords.slice(i, i + CHUNK);
      await Promise.all(chunk.map(r => base44.asServiceRole.entities.BankTransaction.delete(r.id)));
      deleted += chunk.length;
      console.log(`[deleteAllTestTransactions] Deleted ${deleted}/${allRecords.length}`);
    }

    console.log(`[deleteAllTestTransactions] Deleted ${deleted} records`);

    return Response.json({
      success: true,
      deleted,
      message: `Successfully deleted ${deleted} BankTransaction record(s).`,
    });

  } catch (error) {
    console.error('[deleteAllTestTransactions] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});