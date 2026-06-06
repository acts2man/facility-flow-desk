import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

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

    // Look for PCP-related alert types
    const pcpAlerts = allAlerts.filter(a => 
      a.alert_type?.toLowerCase().includes('pcp') ||
      a.alert_type?.toLowerCase().includes('bypass') ||
      a.alert_type?.toLowerCase().includes('override')
    );

    // Group by alert_type to see unique values
    const typeMap = {};
    pcpAlerts.forEach(alert => {
      if (!typeMap[alert.alert_type]) {
        typeMap[alert.alert_type] = [];
      }
      typeMap[alert.alert_type].push({
        id: alert.id,
        resident_id: alert.resident_id,
        title: alert.title,
        description: alert.description,
        triggered_at: alert.triggered_at,
      });
    });

    // Count duplicates by resident (same resident with multiple alert types)
    const residentAlertMap = {};
    pcpAlerts.forEach(alert => {
      if (!residentAlertMap[alert.resident_id]) {
        residentAlertMap[alert.resident_id] = [];
      }
      residentAlertMap[alert.resident_id].push({
        type: alert.alert_type,
        title: alert.title,
        triggered_at: alert.triggered_at,
      });
    });

    const duplicateResidents = Object.entries(residentAlertMap)
      .filter(([_, alerts]) => alerts.length > 1)
      .map(([residentId, alerts]) => ({
        resident_id: residentId,
        alert_count: alerts.length,
        alert_types: alerts.map(a => a.type),
        alert_titles: alerts.map(a => a.title),
      }));

    return Response.json({
      success: true,
      total_pcp_alerts: pcpAlerts.length,
      unique_alert_types: Object.keys(typeMap),
      type_breakdown: Object.entries(typeMap).map(([type, alerts]) => ({
        type,
        count: alerts.length,
        sample_residents: alerts.slice(0, 3).map(a => a.resident_id),
      })),
      duplicate_residents: duplicateResidents,
      diagnosis: duplicateResidents.length > 0
        ? `FOUND ${duplicateResidents.length} residents with multiple PCP alert types (potential duplication)`
        : 'No duplicate PCP alerts found for same resident',
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});