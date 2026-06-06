import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

/**
 * Consolidates duplicate PCP bypass/override alerts
 * - Deletes pcp_bypass alerts (which are redundant)
 * - Keeps pcp_override alerts (which are the source of truth)
 */
Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user || user.role !== 'admin') {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Fetch all unresolved placement alerts
    const allAlerts = await base44.asServiceRole.entities.SystemAlert.filter({
      alert_domain: 'placement',
      resolved_at: null,
    });

    // Find all pcp_bypass and pcp_override alerts
    const pcpBypassAlerts = allAlerts.filter(a => a.alert_type === 'pcp_bypass');
    const pcpOverrideAlerts = allAlerts.filter(a => a.alert_type === 'pcp_override');

    // Build map of resident IDs with pcp_override alerts
    const overrideResidentIds = new Set(pcpOverrideAlerts.map(a => a.resident_id));

    // Identify pcp_bypass alerts that have corresponding pcp_override alerts
    const bypassAlertsToDELETE = pcpBypassAlerts.filter(a => 
      overrideResidentIds.has(a.resident_id)
    );

    // Delete the pcp_bypass alerts
    let deletedCount = 0;
    for (const alert of bypassAlertsToDELETE) {
      await base44.asServiceRole.entities.SystemAlert.delete(alert.id);
      deletedCount++;
    }

    return Response.json({
      success: true,
      consolidated: true,
      pcp_bypass_alerts_deleted: deletedCount,
      pcp_override_alerts_retained: pcpOverrideAlerts.length,
      message: `Deleted ${deletedCount} redundant pcp_bypass alerts. Kept ${pcpOverrideAlerts.length} pcp_override alerts.`,
    });
  } catch (error) {
    return Response.json({ 
      success: false,
      error: error.message 
    }, { status: 500 });
  }
});