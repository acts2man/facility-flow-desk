import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const PLAID_ENV = Deno.env.get("PLAID_ENV") || "sandbox";
const PLAID_BASE = `https://${PLAID_ENV}.plaid.com`;

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });

    const body = await req.json();
    const { llc_id } = body;

    const response = await fetch(`${PLAID_BASE}/link/token/create`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: Deno.env.get("PLAID_CLIENT_ID"),
        secret: Deno.env.get("PLAID_SECRET"),
        client_name: "Sacramento Senior Care",
        country_codes: ["US"],
        language: "en",
        user: { client_user_id: user.id || user.email },
        products: ["transactions"],
        webhook: null,
      }),
    });

    const data = await response.json();
    if (!response.ok) {
      return Response.json({ error: data.error_message || "Plaid error" }, { status: 400 });
    }

    return Response.json({ link_token: data.link_token });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});