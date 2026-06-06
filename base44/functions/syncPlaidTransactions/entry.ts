import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const PLAID_ENV = Deno.env.get("PLAID_ENV") || "sandbox";
const PLAID_BASE = `https://${PLAID_ENV}.plaid.com`;

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });

    const { bank_account_id } = await req.json();
    if (!bank_account_id) return Response.json({ error: "Missing bank_account_id" }, { status: 400 });

    // Get the PlaidConnection for this account
    const connections = await base44.asServiceRole.entities.PlaidConnection.filter({
      bank_account_id,
      active: true,
    });

    if (!connections.length) {
      return Response.json({ error: "No active Plaid connection for this account" }, { status: 404 });
    }

    const connection = connections[0];
    const access_token = connection.plaid_access_token;

    // Get bank account info for LLC linking
    const bankAccounts = await base44.asServiceRole.entities.BankAccount.filter({ id: bank_account_id });
    const bankAccount = bankAccounts[0];

    // Pull transactions — last 90 days
    const endDate = new Date().toISOString().split("T")[0];
    const startDate = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];

    const txRes = await fetch(`${PLAID_BASE}/transactions/get`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: Deno.env.get("PLAID_CLIENT_ID"),
        secret: Deno.env.get("PLAID_SECRET"),
        access_token,
        start_date: startDate,
        end_date: endDate,
        options: { count: 500, offset: 0 },
      }),
    });

    const txData = await txRes.json();
    if (!txRes.ok) {
      await base44.asServiceRole.entities.PlaidConnection.update(connection.id, { sync_status: "error" });
      return Response.json({ error: txData.error_message || "Failed to fetch transactions" }, { status: 400 });
    }

    const transactions = txData.transactions || [];
    let imported = 0;
    let skipped = 0;

    for (const tx of transactions) {
      // Skip pending transactions
      if (tx.pending) { skipped++; continue; }

      // Check for duplicate by plaid_transaction_id
      const existing = await base44.asServiceRole.entities.BankFeedTransaction.filter({
        plaid_transaction_id: tx.transaction_id,
      });

      if (existing.length > 0) { skipped++; continue; }

      // Plaid: positive amount = money leaving account (debit), negative = money coming in (credit)
      const txType = tx.amount > 0 ? "debit" : "credit";

      const newFeed = await base44.asServiceRole.entities.BankFeedTransaction.create({
        bank_account_id,
        llc_id: bankAccount?.llc_id || connection.llc_id || null,
        plaid_transaction_id: tx.transaction_id,
        transaction_date: tx.date,
        amount: Math.abs(tx.amount),
        description: tx.name || tx.merchant_name || "Unknown",
        vendor_name: tx.merchant_name || null,
        transaction_type: txType,
        matched: false,
        notes: tx.category ? tx.category.join(" > ") : null,
      });

      // Immediately promote to BankTransaction
      await base44.asServiceRole.functions.invoke('promoteFeedTransaction', {
        feed_transaction_id: newFeed.id,
      });

      imported++;
    }

    // Update connection sync status
    await base44.asServiceRole.entities.PlaidConnection.update(connection.id, {
      sync_status: "active",
      last_sync_at: new Date().toISOString(),
    });

    return Response.json({ success: true, imported, skipped, total: transactions.length });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});