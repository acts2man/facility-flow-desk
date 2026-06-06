/**
 * auditActivationFailure
 *
 * Triggered when a resident activation completes with missing/invalid billing profile.
 * This is a safety net that:
 *   1. Logs the failure with full details to BillingAuditLog
 *   2. Creates a critical SystemAlert for the billing department
 *   3. Emails the alerts email with details
 *
 * Reasons for invocation:
 *   - no_billing_profile_created: Profile creation silently failed
 *   - incomplete_profile_config: Profile exists but missing recurring_enabled or next_invoice_date
 *   - exception_thrown: handleActivate threw an exception (logged in catch block)
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

// ─── SYNCED FROM src/pages/ActivationWizard.jsx (isBillableAlias) ────────
// Backend defensive guard: even if a caller invokes this function for a
// non-billable profile (charity / manual_only / $0 + automation_disabled),
// we must NOT create a critical ACTIVATION FAILURE alert. Those profiles
// intentionally have no recurring config. Keep byte-for-byte in sync with
// the wizard helper at ActivationWizard.jsx:31.
function isBillableAlias(alias, profile) {
  if (!alias) return true;
  const canonical = (alias.canonical || '').toLowerCase();
  if (canonical === 'charity_subsidy') return false;
  if (alias.manual_only === true) return false;
  if (alias.automation_enabled === false && Number(profile?.rate_amount ?? alias.default_rate ?? 0) === 0) return false;
  return true;
}
// ─── END SYNCED HELPER ──────────────────────────────────────────────────

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    const body = await req.json();
    const {
      resident_id,
      resident_name,
      payer_alias,
      error_type,
      error_message,
      error_stack,
      profile_id,
    } = body;

    if (!resident_id || !error_type) {
      return Response.json({ error: 'Missing required fields' }, { status: 400 });
    }

    // Fix 1: defensive non-billable guard. If we're being asked to fire an
    // incomplete_profile_config alert against a charity/manual-only/$0
    // profile, skip — that profile is intentionally missing recurring config.
    if (error_type === 'incomplete_profile_config' && profile_id) {
      try {
        const profile = await base44.asServiceRole.entities.BillingProfile.get(profile_id).catch(() => null);
        const alias = profile?.payer_alias_id
          ? await base44.asServiceRole.entities.PayerAlias.get(profile.payer_alias_id).catch(() => null)
          : null;
        if (profile && !isBillableAlias(alias, profile)) {
          console.log(
            `[auditActivationFailure] SKIP non-billable profile ${profile_id} (canonical=${alias?.canonical || 'unknown'})`
          );
          return Response.json({
            success: true,
            skipped: true,
            reason: `Non-billable profile (${alias?.canonical || 'unknown'}) — incomplete_profile_config not applicable.`,
          });
        }
      } catch (err) {
        // Defensive: if the lookup fails, fall through to original behavior
        // rather than swallowing a legitimate failure.
        console.warn(`[auditActivationFailure] non-billable check failed (continuing): ${err.message}`);
      }
    }

    const now = new Date().toISOString();
    const alertTitle = `⚠️ ACTIVATION FAILURE: ${resident_name}`;
    const alertDescMap = {
      no_billing_profile_created: `Resident was marked placed but billing profile creation failed silently for payer ${payer_alias}. No invoices will generate.`,
      incomplete_profile_config: `Billing profile (${profile_id}) exists but missing recurring_enabled or next_invoice_date. Invoices will not auto-generate.`,
      exception_thrown: `Activation threw exception during billing profile creation: ${error_message}`,
    };

    // Log to BillingAuditLog
    await base44.asServiceRole.entities.BillingAuditLog.create({
      resident_id,
      entity_type: 'BillingProfile',
      entity_id: profile_id || 'unknown',
      action: 'activation_failure',
      field_changes: JSON.stringify({
        error_type,
        error_message,
        error_stack,
      }),
      performed_by: user?.email || 'system',
      performed_at: now,
      notes: `Activation wizard reported failure: ${error_type}. ${error_message || ''}`,
    });

    // Create critical SystemAlert
    const alert = await base44.asServiceRole.entities.SystemAlert.create({
      alert_domain: 'billing',
      alert_type: 'activation_billing_profile_missing',
      severity: 'critical',
      resident_id,
      triggered_at: now,
      triggered_by_action: 'ActivationWizard.handleActivate',
      grace_period_minutes: 0, // Immediate action required
      title: alertTitle,
      description: alertDescMap[error_type] || `Unknown error: ${error_type}`,
      context_key: `activation_failure_${resident_id}_${error_type}`,
      action_url: `/residents/${resident_id}?tab=billing`,
      notify_roles: ['accounting_manager', 'resident_services_coordinator'],
    });

    console.log(
      `[auditActivationFailure] ✓ Alert created: ${alert.id} | ${resident_name} | ${error_type}`
    );

    // Attempt email notification (optional — don't block if it fails)
    const supportEmail = 'billing-alerts@company.com';
    try {
      await base44.integrations.Core.SendEmail({
        to: supportEmail,
        subject: `🚨 CRITICAL: Activation Failure — ${resident_name}`,
        body: `
Activation Wizard Failure Report
===============================

Resident: ${resident_name} (ID: ${resident_id})
Payer: ${payer_alias}
Error Type: ${error_type}

Details:
${alertDescMap[error_type]}

${error_message ? `Exception: ${error_message}` : ''}

Action Required:
- Navigate to: /residents/${resident_id}?tab=billing
- Manually create a billing profile or investigate why automated creation failed
- Once fixed, mark alert as resolved in SystemAlert

Timestamp: ${now}
Alert ID: ${alert.id}
        `,
      });
    } catch (emailErr) {
      console.warn(
        `[auditActivationFailure] Email notification failed (non-blocking): ${emailErr.message}`
      );
    }

    return Response.json({
      success: true,
      alert_id: alert.id,
      message: `Activation failure logged and alert created for ${resident_name}`,
    });
  } catch (error) {
    console.error('[auditActivationFailure] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});