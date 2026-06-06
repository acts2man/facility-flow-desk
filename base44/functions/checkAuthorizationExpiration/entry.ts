import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  const base44 = createClientFromRequest(req);

  const user = await base44.auth.me().catch(() => null);
  if (user && user.role !== 'admin') {
    return Response.json({ error: 'Forbidden' }, { status: 403 });
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  // Load all active billing profiles that have authorization
  const [profiles, residents, aliases, existingAlerts, existingBlockAlerts] = await Promise.all([
    base44.asServiceRole.entities.BillingProfile.filter({ status: 'active' }),
    base44.asServiceRole.entities.Resident.list(),
    base44.asServiceRole.entities.PayerAlias.list(),
    base44.asServiceRole.entities.SystemAlert.filter({ alert_domain: 'billing', alert_type: 'authorization_expiring' }),
    base44.asServiceRole.entities.SystemAlert.filter({ alert_domain: 'billing', alert_type: 'loa_expired_invoice_blocked' }),
  ]);

  const residentMap = Object.fromEntries(residents.map(r => [r.id, r]));
  const aliasMap = Object.fromEntries(aliases.map(a => [a.id, a]));

  // Active unresolved alert keys
  const existingKeys = new Set(existingAlerts.filter(a => !a.resolved_at).map(a => a.context_key));

  const toCreate = [];
  const toResolve = [];

  for (const profile of profiles) {
    if (!profile.authorization_required) continue;
    if (!profile.authorization_exp_date) continue;

    const alias = aliasMap[profile.payer_alias_id];
    if (alias && !alias.authorization_required) continue;

    const expDate = new Date(profile.authorization_exp_date + 'T00:00:00');
    const daysLeft = Math.round((expDate - today) / 86400000);

    const contextKey = `auth_${profile.id}`;
    const resident = residentMap[profile.resident_id];
    const residentName = resident ? `${resident.first_name} ${resident.last_name}` : 'Unknown Resident';
    const payerName = profile.payer_name || 'Unknown Payer';

    if (daysLeft <= 30) {
      // Need an alert — create if not already open
      if (!existingKeys.has(contextKey)) {
        const severity = daysLeft <= 0 ? 'critical' : daysLeft <= 7 ? 'critical' : 'warning';
        const titleSuffix = daysLeft < 0
          ? `EXPIRED ${Math.abs(daysLeft)}d ago`
          : daysLeft === 0 ? 'expires TODAY'
          : `expires in ${daysLeft}d`;

        toCreate.push({
          alert_domain: 'billing',
          alert_type: 'authorization_expiring',
          severity,
          resident_id: profile.resident_id,
          title: `${residentName} — ${payerName} authorization ${titleSuffix}`,
          description: `Authorization end date: ${profile.authorization_exp_date}. Please renew the payer program authorization.`,
          action_url: `/residents/${profile.resident_id}?tab=billing`,
          context_key: contextKey,
          triggered_at: new Date().toISOString(),
          grace_period_minutes: 0,
        });
      }
    } else {
      // Auth is fine (>30 days out) — resolve any open alert
      if (existingKeys.has(contextKey)) {
        const alert = existingAlerts.find(a => a.context_key === contextKey && !a.resolved_at);
        if (alert) toResolve.push(alert.id);
      }
    }
  }

  // Also resolve alerts for profiles that no longer exist or no longer require auth
  for (const alert of existingAlerts.filter(a => !a.resolved_at)) {
    const profileId = alert.context_key?.replace('auth_', '');
    const profile = profiles.find(p => p.id === profileId);
    if (!profile || !profile.authorization_required || !profile.authorization_exp_date) {
      if (!toResolve.includes(alert.id)) toResolve.push(alert.id);
    }
  }

  // Auto-resolve loa_expired_invoice_blocked alerts when LOA is renewed.
  // Pattern mirrors the authorization_expiring resolve loop above.
  const blockToResolve = [];
  for (const alert of existingBlockAlerts.filter(a => !a.resolved_at)) {
    const profileId = alert.context_key?.replace('loa_blocked_', '');
    const profile = profiles.find(p => p.id === profileId);
    if (!profile) {
      blockToResolve.push(alert.id);
      continue;
    }
    // LOA is valid again if exp date is null (cleared) or today <= exp date
    if (!profile.authorization_exp_date) {
      blockToResolve.push(alert.id);
      continue;
    }
    const expDate = new Date(profile.authorization_exp_date + 'T00:00:00');
    if (today <= expDate) blockToResolve.push(alert.id);
  }

  if (toCreate.length > 0) {
    await base44.asServiceRole.entities.SystemAlert.bulkCreate(toCreate);
  }
  for (const id of toResolve) {
    await base44.asServiceRole.entities.SystemAlert.update(id, {
      resolved_at: new Date().toISOString(),
      resolved_by: 'system',
    });
  }
  for (const id of blockToResolve) {
    await base44.asServiceRole.entities.SystemAlert.update(id, {
      resolved_at: new Date().toISOString(),
      resolved_by: 'system',
    });
  }

  return Response.json({
    success: true,
    alerts_created: toCreate.length,
    alerts_resolved: toResolve.length + blockToResolve.length,
    block_alerts_resolved: blockToResolve.length,
    profiles_checked: profiles.filter(p => p.authorization_required && p.authorization_exp_date).length,
  });
});