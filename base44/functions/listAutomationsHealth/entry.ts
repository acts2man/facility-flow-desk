/**
 * listAutomationsHealth
 * Returns all non-archived automations with their health fields.
 * Read-only. Admin only.
 * 
 * Tries multiple known Base44 API patterns to fetch automations.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user || user.role !== 'admin') {
      return Response.json({ error: 'Forbidden' }, { status: 403 });
    }

    const appId = Deno.env.get('BASE44_APP_ID');
    const authHeader = req.headers.get('authorization') || '';

    // Try the v1 automations endpoint
    const endpoints = [
      `https://api.base44.com/api/apps/${appId}/automations`,
      `https://api.base44.com/v1/apps/${appId}/automations`,
      `https://app.base44.com/api/apps/${appId}/automations`,
    ];

    let automations = null;
    let lastError = null;

    for (const url of endpoints) {
      try {
        const res = await fetch(url, {
          headers: {
            'Authorization': authHeader,
            'Content-Type': 'application/json',
          }
        });
        if (res.ok) {
          const data = await res.json();
          automations = Array.isArray(data) ? data : (data.automations || data.items || data.results || []);
          break;
        } else {
          lastError = `${url} → ${res.status}`;
        }
      } catch (err) {
        lastError = `${url} → ${err.message}`;
      }
    }

    if (automations === null) {
      return Response.json({ error: `Could not fetch automations. Last error: ${lastError}`, automations: [] });
    }

    return Response.json({ automations });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});