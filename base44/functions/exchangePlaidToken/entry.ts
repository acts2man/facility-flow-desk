import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const PLAID_ENV = Deno.env.get("PLAID_ENV") || "sandbox";
const PLAID_BASE = `https://${PLAID_ENV}.plaid.com`;

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });

    const { public_token, bank_account_id, llc_id } = await req.json();
    if (!public_token || !bank_account_id || !llc_id) {
      return Response.json({ error: "Missing required fields" }, { status: 400 });
    }

    // Exchange public token for access token
    const exchangeRes = await fetch(`${PLAID_BASE}/item/public_token/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: Deno.env.get("PLAID_CLIENT_ID"),
        secret: Deno.env.get("PLAID_SECRET"),
        public_token,
      }),
    });
    const exchangeData = await exchangeRes.json();
    if (!exchangeRes.ok) {
      return Response.json({ error: exchangeData.error_message || "Token exchange failed" }, { status: 400 });
    }

    const { access_token, item_id } = exchangeData;

    // Get Plaid account details
    const accountsRes = await fetch(`${PLAID_BASE}/accounts/get`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: Deno.env.get("PLAID_CLIENT_ID"),
        secret: Deno.env.get("PLAID_SECRET"),
        access_token,
      }),
    });
    const accountsData = await accountsRes.json();
    const plaidAccount = accountsData.accounts?.[0];

    // Save PlaidConnection record
    const existing = await base44.asServiceRole.entities.PlaidConnection.filter({ bank_account_id });
    
    const connectionData = {
      bank_account_id,
      llc_id,
      plaid_access_token: access_token,
      plaid_item_id: item_id,
      plaid_account_id: plaidAccount?.account_id || null,
      institution_name: accountsData.item?.institution_id || null,
      active: true,
      sync_status: "active",
      last_sync_at: null,
    };

    if (existing.length > 0) {
      await base44.asServiceRole.entities.PlaidConnection.update(existing[0].id, connectionData);
    } else {
      await base44.asServiceRole.entities.PlaidConnection.create(connectionData);
    }

    return Response.json({ success: true });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});