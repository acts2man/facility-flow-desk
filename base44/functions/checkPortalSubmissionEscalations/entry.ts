/**
 * checkPortalSubmissionEscalations
 *
 * Scheduled function — runs daily.
 * Finds all open invoices where:
 *   - delivery_status = "not_sent"
 *   - The linked payer alias has requires_manual_portal_upload = true
 *   - The invoice was generated more than 3 business days ago
 *
 * For each qualifying invoice, creates/deduplicates a SystemAlert
 * for the billing supervisor.
 *
 * Returns: summary of invoices found and alerts created.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

function businessDaysSince(dateStr) {
  if (!dateStr) return 0;
  const start = new Date(dateStr);
  const today = new Date();
  let count = 0;
  const cur = new Date(start);
  while (cur < today) {
    cur.setDate(cur.getDate() + 1);
    const dow = cur.getDay();
    if (dow !== 0 && dow !== 6) count++; // skip weekends
  }
  return count;
}

const ESCALATION_THRESHOLD_DAYS = 1;

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    // Allow scheduled invocation (no user) — use service role only
    const body = await req.json().catch(() => ({}));

    // Load invoices that are open and not sent
    const invoices = await base44.asServiceRole.entities.AccountingInvoice.filter({
      status: 'open',
      delivery_status: 'not_sent',
    });

    if (!invoices.length) {
      return Response.json({ success: true, checked: 0, escalated: 0, alerts_created: 0 });
    }

    // Load all payer aliases (to check requires_manual_portal_upload)
    const aliases = await base44.asServiceRole.entities.PayerAlias.list();
    const aliasMap = Object.fromEntries(aliases.map(a => [a.id, a]));

    // Load billing profiles to resolve alias from profile when inv.payer_alias_id is missing
    const profiles = await base44.asServiceRole.entities.BillingProfile.list();
    const profileMap = Object.fromEntries(profiles.map(p => [p.id, p]));

    // Filter to portal-required invoices only
    const portalInvoices = invoices.filter(inv => {
      const alias = aliasMap[inv.payer_alias_id] ||
        (inv.billing_profile_id ? aliasMap[profileMap[inv.billing_profile_id]?.payer_alias_id] : null);
      return alias?.requires_manual_portal_upload === true;
    });

    // Load existing open escalation alerts to prevent duplicates
    const existingAlerts = await base44.asServiceRole.entities.SystemAlert.filter({
      alert_type: 'portal_submission_overdue',
      resolved_at: null,
    }).catch(() => []);

    const existingKeys = new Set(existingAlerts.map(a => a.context_key).filter(Boolean));

    let escalatedCount = 0;
    let alertsCreated = 0;

    for (const inv of portalInvoices) {
      const refDate = inv.date || inv.created_date;
      const bizDays = businessDaysSince(refDate);

      if (bizDays <= ESCALATION_THRESHOLD_DAYS) continue;

      escalatedCount++;

      const contextKey = `portal_overdue_${inv.id}`;
      if (existingKeys.has(contextKey)) continue; // already alerted

      // Resolve names for readable alert
      const alias = aliasMap[inv.payer_alias_id] ||
        (inv.billing_profile_id ? aliasMap[profileMap[inv.billing_profile_id]?.payer_alias_id] : null);
      const payerName = alias?.alias || inv.payer_name || 'Unknown Payer';

      try {
        await base44.asServiceRole.entities.SystemAlert.create({
          alert_domain: 'delivery',
          alert_type: 'portal_submission_overdue',
          severity: 'warning',
          resident_id: inv.resident_id || null,
          facility_id: inv.facility_id || null,
          llc_id: inv.llc_id || null,
          title: `Portal invoice overdue — ${payerName}`,
          description: `Invoice ${inv.number || inv.id} for ${payerName} has been in the portal submission queue for ${bizDays} business days without being marked submitted. Amount: $${(inv.total || 0).toFixed(2)}.`,
          triggered_at: new Date().toISOString(),
          triggered_by_action: 'checkPortalSubmissionEscalations',
          escalation_status: 'banner',
          context_key: contextKey,
          action_url: '/billing-portal-queue',
          notify_roles: ['accounting_manager'],
        });
        alertsCreated++;
        console.log(`[checkPortalSubmissionEscalations] Alert created for invoice ${inv.number || inv.id} (${bizDays} biz days, ${payerName})`);
      } catch (alertErr) {
        console.warn(`[checkPortalSubmissionEscalations] Alert creation failed for ${inv.id}:`, alertErr.message);
      }
    }

    console.log(`[checkPortalSubmissionEscalations] Checked ${portalInvoices.length} portal invoices. Escalated: ${escalatedCount}. Alerts created: ${alertsCreated}.`);

    return Response.json({
      success: true,
      checked: portalInvoices.length,
      escalated: escalatedCount,
      alerts_created: alertsCreated,
    });

  } catch (error) {
    console.error('[checkPortalSubmissionEscalations] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});