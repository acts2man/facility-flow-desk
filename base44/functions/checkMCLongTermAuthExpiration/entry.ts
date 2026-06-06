import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (user?.role !== 'admin') {
      return Response.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
    }

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    // Fetch all active MC Long Term billing profiles with an auth exp date
    const profiles = await base44.asServiceRole.entities.BillingProfile.filter({ status: 'active' });
    const mcLongTermProfiles = profiles.filter(p => {
      const canonical = (p.payer_type || '').toLowerCase();
      return (canonical.includes('mastercare') && canonical.includes('long')) && p.authorization_exp_date;
    });

    // Fetch users to find RSC and Accounting roles
    const users = await base44.asServiceRole.entities.User.list();
    const rscUsers = users.filter(u => u.role === 'resident_services_coordinator');
    const accountingUsers = users.filter(u => u.role === 'accounting_manager' || u.role === 'accountant');

    // Fetch existing open alerts today (dedup)
    const existingAlerts = await base44.asServiceRole.entities.SystemAlert.filter({ resolved_at: null });
    const existingKeys = new Set(existingAlerts.map(a => a.context_key));

    const alertsToCreate = [];
    const emailsToSend = [];

    for (const profile of mcLongTermProfiles) {
      const expDate = new Date(profile.authorization_exp_date + 'T00:00:00');
      const daysUntilExp = Math.round((expDate - today) / (1000 * 60 * 60 * 24));

      // Only alert at 30 days or fewer (and not already expired)
      if (daysUntilExp > 30 || daysUntilExp < 0) continue;

      const contextKey = `mc_lt_auth_exp_${profile.id}`;
      if (existingKeys.has(contextKey)) continue;

      // Fetch resident name
      let residentName = 'Unknown Resident';
      try {
        const residents = await base44.asServiceRole.entities.Resident.filter({ id: profile.resident_id });
        if (residents[0]) {
          residentName = `${residents[0].first_name} ${residents[0].last_name}`;
        }
      } catch (_) {}

      const severity = daysUntilExp <= 7 ? 'critical' : 'warning';
      const expFormatted = expDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

      alertsToCreate.push({
        alert_domain: 'authorization',
        alert_type: 'mc_long_term_auth_expiring',
        severity,
        resident_id: profile.resident_id,
        triggered_at: new Date().toISOString(),
        triggered_by_action: 'checkMCLongTermAuthExpiration',
        title: `MasterCare Long Term Auth Expiring — ${residentName}`,
        description: `Authorization expires ${expFormatted} (${daysUntilExp} day${daysUntilExp === 1 ? '' : 's'} remaining). Renewal must be submitted to MasterCare before expiration.`,
        action_url: `/residents/${profile.resident_id}`,
        context_key: contextKey,
        grace_period_minutes: 0,
        notify_roles: ['accounting_manager', 'resident_services_coordinator'],
      });

      // Build email list: RSC primary, Accounting backup
      const emailTargets = [
        ...rscUsers.map(u => u.email),
        ...accountingUsers.map(u => u.email),
      ].filter(Boolean);

      for (const email of emailTargets) {
        emailsToSend.push({
          to: email,
          subject: `⚠ MC Long Term Auth Expiring in ${daysUntilExp} day${daysUntilExp === 1 ? '' : 's'} — ${residentName}`,
          body: `Hi,\n\nThis is a reminder that the MasterCare Long Term authorization for ${residentName} is expiring on ${expFormatted} — ${daysUntilExp} day${daysUntilExp === 1 ? '' : 's'} from today.\n\nPlease initiate renewal with MasterCare immediately to avoid a billing gap.\n\nResident Profile: ${profile.resident_id}\n\n— Sacramento Senior Care System`,
        });
      }
    }

    // Create alerts
    if (alertsToCreate.length > 0) {
      await base44.asServiceRole.entities.SystemAlert.bulkCreate(alertsToCreate);
    }

    // Send emails
    for (const emailPayload of emailsToSend) {
      await base44.asServiceRole.integrations.Core.SendEmail(emailPayload);
    }

    return Response.json({
      success: true,
      alerts_created: alertsToCreate.length,
      emails_sent: emailsToSend.length,
      profiles_checked: mcLongTermProfiles.length,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});