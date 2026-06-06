/**
 * auditBillingEntityCoverage
 * Shows which BillingEntity records exist and which LLCs they cover
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user || user.role !== 'admin') {
      return Response.json({ error: 'Admin access required' }, { status: 403 });
    }

    const [allBillingEntities, allLLCs] = await Promise.all([
      base44.asServiceRole.entities.BillingEntity.list(),
      base44.asServiceRole.entities.LLC.list(),
    ]);

    return Response.json({
      total_billing_entities: allBillingEntities.length,
      total_llcs: allLLCs.length,
      billing_entities: allBillingEntities.map(be => ({
        id: be.id,
        display_name: be.display_name,
        legal_name: be.legal_name,
      })),
      llcs: allLLCs.map(llc => ({
        id: llc.id,
        llc_id: llc.llc_id,
        name: llc.name,
      })),
    });

  } catch (error) {
    console.error('[auditBillingEntityCoverage] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});