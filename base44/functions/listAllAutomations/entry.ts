/**
 * This function mirrors the platform's automation list for the dashboard.
 * It returns a static response — automations are managed via the platform's
 * create_automation and manage_automation tools, not through this app.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user || user.role !== 'admin') {
      return Response.json({ error: 'Admin access required' }, { status: 403 });
    }

    // Return empty array — automations are managed at the platform level
    // Users should use the Base44 dashboard or CLI to create/manage automations
    return Response.json({ automations: [] });
  } catch (error) {
    console.error('Error listing automations:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});