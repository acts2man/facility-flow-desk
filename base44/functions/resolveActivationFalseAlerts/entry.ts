/**
 * resolveActivationFalseAlerts
 *
 * One-time cleanup: resolves pending_activation SystemAlerts for residents
 * who have an active billing profile (billing_active=true, recurring_enabled=true).
 * These were created as false positives when activation_score was null.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const LOG = '[resolveActivationFalseAlerts]';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const now = new Date().toISOString();

    // Get all open pending_activation alerts
    const openAlerts = await base44.asServiceRole.entities.SystemAlert.filter({
      alert_type: 'pending_activation',
      resolved_at: null,
    });
    console.log(`${LOG} Found ${openAlerts.length} open pending_activation alerts`);

    if (openAlerts.length === 0) {
      return Response.json({ success: true, resolved: 0, remaining: 0, details: [] });
    }

    // Get all active billing profiles (billing_active=true, recurring_enabled=true)
    const activeProfiles = await base44.asServiceRole.entities.BillingProfile.filter({
      billing_active: true,
      recurring_enabled: true,
      status: 'active',
    });

    // Build set of resident IDs that have an active billing profile
    const residentsWithActiveProfile = new Set(activeProfiles.map(p => p.resident_id));
    console.log(`${LOG} ${residentsWithActiveProfile.size} residents have active billing profiles`);

    const resolved = [];
    const remaining = [];

    for (const alert of openAlerts) {
      const residentId = alert.resident_id;
      if (!residentId) {
        remaining.push({ alert_id: alert.id, title: alert.title, reason: 'no resident_id' });
        continue;
      }

      if (residentsWithActiveProfile.has(residentId)) {
        // Has active billing — false positive, resolve it
        await base44.asServiceRole.entities.SystemAlert.update(alert.id, {
          resolved_at: now,
          resolved_by: 'system (false positive — null activation_score at field creation)',
        });
        resolved.push({ alert_id: alert.id, title: alert.title, resident_id: residentId });
        console.log(`${LOG} ✓ Resolved: ${alert.title}`);
      } else {
        remaining.push({ alert_id: alert.id, title: alert.title, resident_id: residentId, reason: 'no active billing profile' });
        console.log(`${LOG} → Keeping: ${alert.title}`);
      }
    }

    console.log(`${LOG} DONE — resolved: ${resolved.length}, remaining: ${remaining.length}`);

    return Response.json({
      success: true,
      resolved: resolved.length,
      remaining: remaining.length,
      resolved_list: resolved,
      remaining_list: remaining,
    });

  } catch (error) {
    console.error(`${LOG} FATAL:`, error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});