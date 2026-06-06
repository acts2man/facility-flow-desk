/**
 * triggerCollectionEscalation
 *
 * Synchronous side effect that runs immediately when a "Mark Escalated"
 * CollectionEffort is logged via the workspace's LogEscalationDialog.
 * This is PR-3-B of the Collections Phase 2 workstream — it does the manual-
 * escalation routing only. The daily ladder/sweep + auto-resolve are PR-3-C.
 *
 * Behavior:
 *   1. Load the originating CollectionEffort + parent CollectionCase + Resident.
 *   2. Determine target_type from escalated_to_role:
 *        functional role (home_director, accounting_manager, etc.) → "role"
 *        external destination (sent_to_legal, owner, payee_service, etc.) → "email_only"
 *   3. Create a CollectionEscalation row (workflow state — status="open",
 *      severity="warning", notify_roles seeded with escalated_to_role for the
 *      sweep's ladder to expand later). Idempotent on collection_effort_id —
 *      if an escalation already exists for this effort (double-click / dialog
 *      re-save), return the existing record instead of creating a duplicate.
 *   4. If target_type="role": create a SystemAlert (alert_domain="collections",
 *      assigned_role=escalated_to_role for sidebar visibility) and write its
 *      id back to escalation.system_alert_id. For target_type="email_only" no
 *      alert is created — the audit trail is the CollectionEscalation row
 *      plus the BillingAuditLog email-send entry below.
 *   5. Compute email recipients:
 *        target_type="role"        → email only if escalated_to_user is set
 *                                    (the courtesy "heads-up to a specific
 *                                    person" channel; role-holders see the
 *                                    in-CRM alert)
 *        target_type="email_only"  → email if escalated_to_user is set; else
 *                                    no recipient (log warning, persist row
 *                                    with email_status="no_recipient")
 *   6. Send via Resend, mirroring processInvoiceDelivery's pattern. Wrap in
 *      try/catch — an email failure must NEVER fail escalation creation
 *      (Phase 1 behavior preserved: the effort + CollectionEscalation row
 *      always persist).
 *   7. Update the CollectionEscalation row with email_status / email_sent_at /
 *      email_recipients / email_resend_id BEFORE returning so callers see
 *      the final state.
 *   8. Log the email send (success OR failure) to BillingAuditLog as forensic
 *      record — matches processInvoiceDelivery's audit pattern.
 *
 * Out of scope for this PR:
 *   - The daily ladder / severity bumps / role expansion sweep (PR-3-C)
 *   - Auto-resolve when case closes (PR-3-C)
 *   - Acknowledge/reassign/resolve UI + sidebar Collections tab (PR-3-D)
 *
 * Input:  { collection_effort_id: string }
 * Output: { success, escalation_id, system_alert_id, emailed, recipients,
 *           email_status, target_type, was_duplicate }
 */

import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

// ─── INLINED FROM base44/_shared/getUsersInRole.ts ─────────────────────────
// Deno backend functions in Base44 cannot cross-import from sibling files
// (the unresolved import crashes the function at boot, surfacing as a 404
// on every invocation). The canonical copy lives at
// base44/_shared/getUsersInRole.ts as a reference / documentation source.
// Any backend function that needs these helpers must inline them — keep
// all copies in sync with the canonical version.

/**
 * Canonical functional role keys (mirror of src/lib/permissions.js role
 * registry). Used to distinguish real roles from external escalation
 * destinations like "owner" / "sent_to_legal" / "payee_service" which
 * are routing labels, not roles.
 */
const FUNCTIONAL_ROLE_KEYS = new Set([
  'caregiver',
  'home_admin',
  'home_director',
  'accounting_manager',
  'resident_services_coordinator',
  'executive_director',
  'office_manager',
  'compliance_manager',
  'app_manager',
  'it_department',
  'placement_agent',
]);

function isFunctionalRole(roleKey: string): boolean {
  return typeof roleKey === 'string' && FUNCTIONAL_ROLE_KEYS.has(roleKey);
}

/**
 * "All active users holding role X" lookup. Returns the User entity rows
 * for everyone whose FunctionalAssignment.assigned_role matches roleKey,
 * filtered to is_active=true. Empty-set is a clean return value, not an
 * error — callers use this to decide whether to fall back to email.
 *
 * Not currently called by this function (the PR-3-B recipient logic was
 * simplified to "escalated_to_user only"), but kept inline so future
 * Phase 2 logic in this file can use it without re-introducing the
 * cross-import that previously broke the function at boot.
 */
// deno-lint-ignore no-unused-vars
async function getUsersInRole(base44: any, roleKey: string): Promise<any[]> {
  if (!roleKey || typeof roleKey !== 'string') return [];
  const assignments = await base44.asServiceRole.entities.FunctionalAssignment.filter({
    assigned_role: roleKey,
  }).catch(() => []);
  const emails = Array.from(new Set(
    (assignments || []).map((a: any) => a?.user_email).filter(Boolean),
  ));
  if (emails.length === 0) return [];
  const users = await base44.asServiceRole.entities.User.filter({
    email: { $in: emails },
    is_active: true,
  }).catch(() => []);
  return users || [];
}
// ─── END INLINED HELPERS ───────────────────────────────────────────────────

// ─── Local mirror of LogEscalationDialog.ESCALATION_TARGETS labels ──────────
// Keep in sync with src/components/collections/LogEscalationDialog.jsx:31–42.
// Deno backend functions can't cross-import from src/, and the trigger needs
// the display name for the SystemAlert title and email subject. If the dialog
// adds a new escalation target, mirror it here.
const ESCALATION_TARGET_LABELS: Record<string, string> = {
  home_director: 'Home Director',
  executive_director: 'Executive Director',
  owner: 'Owner',
  accounting_manager: 'Accounting Manager',
  payee_service: 'Payee Service',
  family_responsible_party: 'Family / Responsible Party',
  payer_rep: 'Payer Representative',
  sent_to_legal: 'Sent to Legal',
  demand_letter_sent: 'Demand Letter Sent',
  other: 'Other',
};

function displayRole(roleKey: string): string {
  return ESCALATION_TARGET_LABELS[roleKey] || roleKey;
}

function buildEmailHtml(args: {
  residentName: string;
  roleKey: string;
  reason: string;
  caseId: string;
  balanceStr: string;
  daysOverdueText: string;
}): string {
  const link = `https://sacseniorcarecrm.com/finance-collections?case=${encodeURIComponent(args.caseId)}`;
  // Plain inline HTML — matches the simple style processInvoiceDelivery uses.
  return `
    <div style="font-family: -apple-system, Segoe UI, Helvetica, Arial, sans-serif; font-size: 14px; color: #111; max-width: 560px;">
      <p style="margin: 0 0 12px;"><strong>A collections case has been escalated to ${displayRole(args.roleKey)}.</strong></p>
      <table style="border-collapse: collapse; margin: 12px 0;">
        <tr><td style="padding: 4px 12px 4px 0; color: #555;">Resident</td><td style="padding: 4px 0; font-weight: 600;">${args.residentName}</td></tr>
        <tr><td style="padding: 4px 12px 4px 0; color: #555;">Balance</td><td style="padding: 4px 0;">${args.balanceStr}</td></tr>
        ${args.daysOverdueText ? `<tr><td style="padding: 4px 12px 4px 0; color: #555;">Aging</td><td style="padding: 4px 0;">${args.daysOverdueText}</td></tr>` : ''}
      </table>
      <p style="margin: 12px 0;"><strong>Reason:</strong><br>${(args.reason || '(no reason provided)').replace(/\n/g, '<br>')}</p>
      <p style="margin: 16px 0;"><a href="${link}" style="background: #2563eb; color: #fff; padding: 8px 14px; text-decoration: none; border-radius: 4px;">Open in Collections Workspace</a></p>
      <p style="margin: 16px 0 0; color: #888; font-size: 12px;">This is an automated notification from the Sacramento Senior Care CRM. Reply directly to the operator who escalated the case for follow-up.</p>
    </div>
  `;
}

function formatBalance(amount: any): string {
  const n = Number(amount) || 0;
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

Deno.serve(async (req) => {
  let escalationId: string | null = null;
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch(() => null);
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const body = await req.json().catch(() => ({}));
    const { collection_effort_id } = body || {};
    if (!collection_effort_id) {
      return Response.json({ error: 'collection_effort_id is required' }, { status: 400 });
    }

    // ── 1. Load the effort + parent case + resident ────────────────────────
    const efforts = await base44.asServiceRole.entities.CollectionEffort.filter({ id: collection_effort_id });
    const effort = efforts?.[0];
    if (!effort) {
      return Response.json({ error: 'CollectionEffort not found' }, { status: 404 });
    }
    if (effort.outcome !== 'escalated') {
      return Response.json({ error: `Effort outcome must be "escalated" (got "${effort.outcome}")` }, { status: 400 });
    }
    if (!effort.collection_case_id) {
      return Response.json({ error: 'Effort has no collection_case_id' }, { status: 400 });
    }

    const cases = await base44.asServiceRole.entities.CollectionCase.filter({ id: effort.collection_case_id });
    const collectionCase = cases?.[0];
    if (!collectionCase) {
      return Response.json({ error: 'CollectionCase not found' }, { status: 404 });
    }

    let resident: any = null;
    if (collectionCase.resident_id) {
      const residents = await base44.asServiceRole.entities.Resident.filter({ id: collectionCase.resident_id }).catch(() => []);
      resident = residents?.[0] || null;
    }
    const residentName = resident
      ? `${resident.first_name || ''} ${resident.last_name || ''}`.trim() || 'Unknown resident'
      : 'Unknown resident';

    // ── 2. Idempotency: return existing escalation if one already exists ──
    // Covers double-click / dialog re-save / network retry. A second invocation
    // with the same collection_effort_id must NOT create a second escalation
    // row, second alert, or send a second email.
    const existing = await base44.asServiceRole.entities.CollectionEscalation.filter({
      collection_effort_id,
    }).catch(() => []);
    if (existing && existing.length > 0) {
      const ex = existing[0];
      return Response.json({
        success: true,
        was_duplicate: true,
        escalation_id: ex.id,
        system_alert_id: ex.system_alert_id || null,
        emailed: ex.email_status === 'sent',
        recipients: ex.email_recipients || [],
        email_status: ex.email_status || 'not_attempted',
        target_type: ex.target_type || null,
      });
    }

    // ── 3. Determine target_type from the escalated_to_role ────────────────
    const roleKey = effort.escalated_to_role || null;
    const escalatedToUser = (effort.escalated_to_user || '').trim() || null;
    const reason = effort.escalation_reason || effort.notes || '';
    const targetType: 'role' | 'email_only' = roleKey && isFunctionalRole(roleKey) ? 'role' : 'email_only';

    const nowIso = new Date().toISOString();

    // ── 4. Create CollectionEscalation (workflow state, email_status default) ─
    const escalationPayload: Record<string, any> = {
      collection_case_id: collectionCase.id,
      collection_effort_id,
      resident_id: collectionCase.resident_id || null,
      facility_id: collectionCase.facility_id || null,
      llc_id: collectionCase.llc_id || null,
      escalated_to_role: roleKey,
      escalated_to_user: escalatedToUser,
      escalation_reason: reason || null,
      target_type: targetType,
      status: 'open',
      current_owner_role: targetType === 'role' ? roleKey : null,
      current_severity: 'warning',
      last_activity_at: nowIso,
      last_escalated_at: nowIso,
      notify_roles: targetType === 'role' && roleKey ? [roleKey] : [],
      created_by: effort.performed_by || user.email,
      created_at: nowIso,
      triggered_by_action: 'collections_escalation_sweep',
      email_status: 'not_attempted',
    };

    const escalation = await base44.asServiceRole.entities.CollectionEscalation.create(escalationPayload);
    escalationId = escalation?.id;
    if (!escalationId) {
      return Response.json({ error: 'CollectionEscalation create returned no id' }, { status: 500 });
    }

    // ── 5. Create SystemAlert (target_type=role only) ──────────────────────
    let systemAlertId: string | null = null;
    if (targetType === 'role' && roleKey) {
      const alert = await base44.asServiceRole.entities.SystemAlert.create({
        alert_domain: 'collections',
        alert_type: 'collection_case_escalation',
        severity: 'warning',
        resident_id: collectionCase.resident_id || null,
        facility_id: collectionCase.facility_id || null,
        llc_id: collectionCase.llc_id || null,
        triggered_at: nowIso,
        triggered_by_action: 'collections_escalation_sweep',
        title: `Escalation: ${residentName} — ${displayRole(roleKey)}`,
        description: reason || `Collections case escalated to ${displayRole(roleKey)}.`,
        action_url: `/finance-collections?case=${encodeURIComponent(collectionCase.id)}`,
        context_key: `collection_escalation_${escalationId}`,
        source_entity_type: 'CollectionEscalation',
        source_entity_id: escalationId,
        // assigned_role drives sidebar visibility (AlertCenter.jsx:67 +
        // AlertBadge.jsx:74). notify_roles is metadata for the PR-3-C sweep's
        // ladder to expand.
        assigned_role: roleKey,
        notify_roles: [roleKey],
      });
      systemAlertId = alert?.id || null;
      if (systemAlertId) {
        await base44.asServiceRole.entities.CollectionEscalation.update(escalationId, {
          system_alert_id: systemAlertId,
        }).catch((err: any) => {
          console.warn(`[triggerCollectionEscalation] Failed to write system_alert_id back: ${err?.message}`);
        });
      }
    }

    // ── 6. Compute email recipients ────────────────────────────────────────
    // Approved logic (operator's spec): for target_type=role, role-holders see
    // the in-CRM alert; email is ONLY sent if escalated_to_user is set (the
    // "extra heads-up to a named person" channel). For email_only, email is
    // sent to escalated_to_user if set. Otherwise no recipient — record the
    // escalation row with email_status=no_recipient.
    const recipientsSet = new Set<string>();
    if (escalatedToUser) recipientsSet.add(escalatedToUser);
    const recipients = Array.from(recipientsSet);

    let emailStatus: 'not_attempted' | 'sent' | 'failed' | 'no_recipient' = 'not_attempted';
    let emailSentAt: string | null = null;
    let emailResendId: string | null = null;
    let emailError: string | null = null;

    if (recipients.length === 0) {
      emailStatus = 'no_recipient';
      console.log(`[triggerCollectionEscalation] No email recipient for escalation ${escalationId} (target_type=${targetType}, role=${roleKey || 'none'})`);
    } else {
      // ── 7. Send via Resend ───────────────────────────────────────────────
      // Mirrors processInvoiceDelivery/entry.ts:520–556 exactly.
      const resendApiKey = Deno.env.get('RESEND_API_KEY');
      if (!resendApiKey) {
        emailStatus = 'failed';
        emailError = 'RESEND_API_KEY not configured';
        emailSentAt = nowIso;
        console.warn(`[triggerCollectionEscalation] ${emailError}`);
      } else {
        const balanceStr = formatBalance(collectionCase.balance_due);
        const daysOverdueText = collectionCase.aging_bucket
          ? `${collectionCase.aging_bucket} bucket`
          : '';
        const subject = `Collections escalation: ${residentName}`;
        const html = buildEmailHtml({
          residentName,
          roleKey: roleKey || 'other',
          reason,
          caseId: collectionCase.id,
          balanceStr,
          daysOverdueText,
        });

        try {
          const sendRes = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${resendApiKey}`,
            },
            body: JSON.stringify({
              from: 'Collections <collections@sacseniorcarecrm.com>',
              to: recipients,
              subject,
              html,
            }),
          });
          if (!sendRes.ok) {
            const errBody = await sendRes.text();
            throw new Error(`Resend HTTP ${sendRes.status} — ${errBody.slice(0, 300)}`);
          }
          const responseData = await sendRes.json().catch(() => ({}));
          emailStatus = 'sent';
          emailSentAt = new Date().toISOString();
          emailResendId = responseData?.id || null;
          console.log(`[triggerCollectionEscalation] Sent escalation email for ${escalationId} to ${recipients.join(', ')} (resend id=${emailResendId})`);
        } catch (err: any) {
          emailStatus = 'failed';
          emailError = err?.message || String(err);
          emailSentAt = new Date().toISOString();
          console.warn(`[triggerCollectionEscalation] Email send failed for ${escalationId}: ${emailError}`);
        }
      }
    }

    // ── 8. Update CollectionEscalation row with final email state ──────────
    // Always runs before returning so the at-a-glance UI surfaces (PR-3-D)
    // see the final state.
    await base44.asServiceRole.entities.CollectionEscalation.update(escalationId, {
      email_status: emailStatus,
      email_sent_at: emailSentAt,
      email_recipients: recipients,
      email_resend_id: emailResendId,
    }).catch((err: any) => {
      console.warn(`[triggerCollectionEscalation] Failed to write email_status back: ${err?.message}`);
    });

    // ── 9. BillingAuditLog forensic record ────────────────────────────────
    // Mirrors processInvoiceDelivery's audit pattern. Captures success AND
    // failure so an operator investigating "did this email send?" can trace
    // it without needing to inspect the CollectionEscalation row directly.
    try {
      const fieldChanges: Record<string, any> = {
        action: emailStatus === 'sent' ? 'escalation_email_sent'
              : emailStatus === 'failed' ? 'escalation_email_failed'
              : 'escalation_no_email_recipient',
        target_type: targetType,
        escalated_to_role: roleKey,
        escalated_to_user: escalatedToUser,
        recipients,
        resend_message_id: emailResendId,
        error: emailError,
      };
      const auditNotes = emailStatus === 'sent'
        ? `Escalation email sent to ${recipients.length} recipient(s) for ${residentName}.`
        : emailStatus === 'failed'
        ? `Escalation email FAILED for ${residentName}: ${emailError}`
        : emailStatus === 'no_recipient'
        ? `Escalation created for ${residentName} — no email recipient (role staffed and no specific user set).`
        : `Escalation created for ${residentName}.`;
      await base44.asServiceRole.entities.BillingAuditLog.create({
        resident_id: collectionCase.resident_id || null,
        entity_type: 'CollectionEscalation',
        entity_id: escalationId,
        action: 'edited',
        field_changes: JSON.stringify(fieldChanges),
        performed_by: effort.performed_by || user.email || 'Collections Automation',
        performed_at: new Date().toISOString(),
        notes: auditNotes,
      });
    } catch (err: any) {
      console.warn(`[triggerCollectionEscalation] BillingAuditLog write failed (non-fatal): ${err?.message}`);
    }

    return Response.json({
      success: true,
      was_duplicate: false,
      escalation_id: escalationId,
      system_alert_id: systemAlertId,
      target_type: targetType,
      emailed: emailStatus === 'sent',
      email_status: emailStatus,
      recipients,
      role_label: roleKey ? displayRole(roleKey) : null,
    });
  } catch (error: any) {
    console.error(`[triggerCollectionEscalation] FATAL: ${error?.message}`);
    // If escalation was already created before the error, return it so the
    // caller knows partial state. Otherwise return 500.
    return Response.json({
      error: error?.message || String(error),
      escalation_id: escalationId,
    }, { status: 500 });
  }
});
