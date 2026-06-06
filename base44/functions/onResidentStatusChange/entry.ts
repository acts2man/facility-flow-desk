/**
 * onResidentStatusChange
 *
 * Entity automation handler — fires on every Resident UPDATE.
 * If the status just changed TO a discharge state and billing profiles
 * are still active, it deactivates them automatically.
 *
 * This is a safety net: the UI already calls dischargeResidentBilling,
 * but this ensures billing always stops regardless of which code path
 * triggered the status change.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const DISCHARGE_STATUSES = new Set(['discharged', 'deceased', 'voluntary_left', 'evicted']);

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json();

    const { event, data, old_data } = body;

    // Only care about update events
    if (event?.type !== 'update') {
      return Response.json({ skipped: true, reason: 'not an update event' });
    }

    const newStatus = data?.status;
    const oldStatus = old_data?.status;

    // Only act if status just transitioned INTO a discharge state
    if (!DISCHARGE_STATUSES.has(newStatus) || DISCHARGE_STATUSES.has(oldStatus)) {
      return Response.json({ skipped: true, reason: `status transition ${oldStatus} → ${newStatus} not a new discharge` });
    }

    const residentId = data?.id || event?.entity_id;
    if (!residentId) {
      return Response.json({ skipped: true, reason: 'no resident_id' });
    }

    // Check if any profiles are still active — if not, billing was already handled by the UI
    const profiles = await base44.asServiceRole.entities.BillingProfile.filter({ resident_id: residentId });
    const stillActive = profiles.filter(p => p.status === 'active' || p.recurring_enabled);

    if (stillActive.length === 0) {
      console.log(`[onResidentStatusChange] Resident ${residentId} → ${newStatus}: billing already deactivated, nothing to do.`);
      return Response.json({ skipped: true, reason: 'billing already deactivated' });
    }

    console.log(`[onResidentStatusChange] Resident ${residentId} → ${newStatus}: ${stillActive.length} active profile(s) found. Deactivating now (safety net).`);

    // Deactivate all remaining active profiles
    const today = new Date().toISOString().split('T')[0];
    const errors = [];
    for (const profile of stillActive) {
      try {
        await base44.asServiceRole.entities.BillingProfile.update(profile.id, {
          billing_active: false,
          recurring_enabled: false,
          status: 'inactive',
          end_date: today,
        });
        console.log(`[onResidentStatusChange] Deactivated profile ${profile.id} (${profile.payer_name})`);
      } catch (err) {
        errors.push({ id: profile.id, error: err.message });
        console.error(`[onResidentStatusChange] Failed profile ${profile.id}:`, err.message);
      }
    }

    // Log a SystemAlert so this safety net activation is visible
    try {
      const resident = profiles[0] ? { id: residentId } : null;
      await base44.asServiceRole.entities.SystemAlert.create({
        alert_domain: 'billing_setup',
        alert_type: 'discharge_billing_safety_net',
        severity: errors.length > 0 ? 'warning' : 'info',
        resident_id: residentId,
        title: `Billing safety net fired — ${newStatus}`,
        description: `Resident status changed to "${newStatus}" without billing pre-deactivation. Safety net deactivated ${stillActive.length - errors.length}/${stillActive.length} profiles.`,
        triggered_at: new Date().toISOString(),
        triggered_by_action: 'onResidentStatusChange',
        resolved_at: errors.length === 0 ? new Date().toISOString() : null,
        context_key: `safety_net_discharge_${residentId}_${newStatus}`,
      });
    } catch (alertErr) {
      console.warn('[onResidentStatusChange] Alert creation failed (non-blocking):', alertErr.message);
    }

    return Response.json({
      success: errors.length === 0,
      deactivated: stillActive.length - errors.length,
      errors,
    });

  } catch (error) {
    console.error('[onResidentStatusChange] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});