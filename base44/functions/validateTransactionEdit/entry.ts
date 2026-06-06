import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { transaction_id, changes } = await req.json();

    if (!transaction_id) {
      return Response.json({ error: 'transaction_id is required' }, { status: 400 });
    }

    // Fetch transaction
    const txn = await base44.asServiceRole.entities.BankTransaction.filter({ id: transaction_id }).then(r => r[0]);

    if (!txn) {
      return Response.json({ error: 'Transaction not found' }, { status: 404 });
    }

    // If reconciled, check for forbidden field changes
    if (txn.reconciled) {
      const forbiddenFields = ['amount', 'allocations', 'expense_category_id'];
      const attemptedChanges = Object.keys(changes || {});
      const forbidden = attemptedChanges.filter(field => forbiddenFields.includes(field));

      if (forbidden.length > 0) {
        return Response.json({
          allowed: false,
          error: 'Reconciled transactions cannot be modified',
          forbidden_fields: forbidden,
        }, { status: 403 });
      }
    }

    return Response.json({
      allowed: true,
      reconciled: txn.reconciled,
      message: 'Transaction edit is allowed',
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});