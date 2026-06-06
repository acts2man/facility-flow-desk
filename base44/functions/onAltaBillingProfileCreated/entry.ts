/**
 * onAltaBillingProfileCreated
 *
 * Entity automation — fires when a BillingProfile is created for an Alta resident.
 * Creates a SystemAlert reminding staff to manually upload the invoice to the Alta portal.
 *
 * Trigger: BillingProfile create, payer_alias_id = 69cd4945835cfac79d3db899
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json();

    const profile = body?.data;
    const profileId = body?.event?.entity_id;

    if (!profileId || !profile?.resident_id) {
      return Response.json({ skipped: true, reason: 'Missing profileId or resident_id' });
    }

    // Confirm this is actually an Alta profile (defensive check)
    const aliases = await base44.asServiceRole.entities.PayerAlias.filter({ id: profile.payer_alias_id });
    const alias = aliases?.[0];
    if (!alias || alias.canonical !== 'alta') {
      return Response.json({ skipped: true, reason: 'Not an Alta payer alias' });
    }

    // Fetch resident name for alert title
    const residents = await base44.asServiceRole.entities.Resident.filter({ id: profile.resident_id });
    const resident = residents?.[0];
    const residentName = resident
      ? `${resident.first_name || ''} ${resident.last_name || ''}`.trim()
      : 'Unknown Resident';

    const now = new Date().toISOString();

    await base44.asServiceRole.entities.SystemAlert.create({
      alert_domain: 'billing',
      alert_type: 'alta_portal_upload',
      severity: 'warning',
      resident_id: profile.resident_id,
      facility_id: profile.facility_id || null,
      triggered_at: now,
      triggered_by_action: 'billing_profile_created',
      grace_period_minutes: 0,
      title: `${residentName} — Alta portal upload required`,
      description: `A billing profile for Alta has been created for ${residentName}. Invoices for this resident must be manually uploaded to the Alta portal. Do not email — portal upload only.`,
      action_url: `/residents/${profile.resident_id}?tab=billing`,
      escalation_status: 'none',
      context_key: profileId,
    });

    console.log(`[onAltaBillingProfileCreated] ✓ SystemAlert created for ${residentName} (profile ${profileId})`);
    return Response.json({ success: true, resident: residentName });

  } catch (error) {
    console.error('[onAltaBillingProfileCreated] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});