import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

/**
 * logCollectionEffort
 * 
 * Creates a CollectionEffort record from a collection action modal.
 * Updates the parent CollectionCase with activity tracking.
 * Handles payment received, disputes, and auto-resolution of alerts.
 * 
 * Idempotent: Returns existing effort if duplicate detected within 60 seconds.
 */
Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    
    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const {
      collection_case_id,
      action_type,           // called, emailed, sent_letter, in_person, ptp_received, payment_received
      sub_type,              // left_message, spoke_to_someone, etc.
      contact_name,
      contact_relationship,
      contact_phone,
      contact_email,
      outcome,               // no_commitment, ptp, partial_payment, disputed, referred, other
      dispute_reason,
      notes,
      amount_promised,
      promise_date,
      amount_collected,
      payment_method,
      payment_reference,
      follow_up_date,
    } = await req.json();

    // ── Fetch CollectionCase ──────────────────────────────────────────────
    const cases = await base44.asServiceRole.entities.CollectionCase.filter({
      id: collection_case_id,
    });
    const collectionCase = cases[0];
    
    if (!collectionCase) {
      return Response.json({ error: 'Collection case not found' }, { status: 404 });
    }

    const now = new Date().toISOString();
    const nowDate = now.split('T')[0];

    // ── Idempotency check: Look for duplicate within 60 seconds ────────────
    const recentEfforts = await base44.asServiceRole.entities.CollectionEffort.filter({
      collection_case_id,
    });

    const sixtySecondsAgo = new Date(Date.now() - 60 * 1000).toISOString();
    const duplicate = recentEfforts.find(e => 
      e.created_date >= sixtySecondsAgo &&
      e.action_type === action_type &&
      e.contact_name === contact_name &&
      e.outcome === outcome
    );

    if (duplicate) {
      return Response.json({
        success: true,
        duplicate: true,
        effort: duplicate,
        collection_case: collectionCase,
        message: 'Duplicate effort detected within 60 seconds. Returning existing record.',
      });
    }

    // ── Create CollectionEffort record ────────────────────────────────────
    const effortData = {
      collection_case_id,
      llc_id: collectionCase.llc_id,
      resident_id: collectionCase.resident_id,
      payer_alias_id: collectionCase.payer_alias_id || null,
      invoice_id: collectionCase.invoice_id || null,
      contact_date: nowDate,
      contact_method: mapActionToMethod(action_type),
      outcome: outcome || null,
      amount_collected: amount_collected || 0,
      follow_up_date: follow_up_date || null,
      notes: notes || null,
      performed_by: user.email,
      contact_name: contact_name || null,
      contact_relationship: contact_relationship || null,
      contact_phone: contact_phone || null,
      contact_email: contact_email || null,
      sub_type: sub_type || null,
      amount_promised: amount_promised || null,
      promise_date: promise_date || null,
      payment_method: payment_method || null,
      payment_reference: payment_reference || null,
    };

    const effort = await base44.asServiceRole.entities.CollectionEffort.create(effortData);

    // ── Update CollectionCase ─────────────────────────────────────────────
    const caseUpdates = {
      last_activity_at: now,
      last_attempt_date: nowDate,
      next_follow_up_date: follow_up_date || null,
      attempt_count: (collectionCase.attempt_count || 0) + 1,
    };

    // If payment received, mark case as resolved
    if (action_type === 'payment_received') {
      caseUpdates.status = 'closed';
    }

    const updatedCase = await base44.asServiceRole.entities.CollectionCase.update(
      collection_case_id,
      caseUpdates
    );

    // ── Auto-resolve alerts if payment received ───────────────────────────
    if (action_type === 'payment_received') {
      const openAlerts = await base44.asServiceRole.entities.SystemAlert.filter({
        resident_id: collectionCase.resident_id,
        alert_type: 'collection_case_stale',
        resolved_at: null,
      });

      for (const alert of openAlerts) {
        await base44.asServiceRole.entities.SystemAlert.update(alert.id, {
          resolved_at: now,
          resolved_by: user.email,
        });
      }
    }

    // ── Create escalation alert if disputed ────────────────────────────────
    if (outcome === 'disputed') {
      const resident = await base44.asServiceRole.entities.Resident.filter({
        id: collectionCase.resident_id,
      }).then(r => r[0]);

      const residentName = resident 
        ? `${resident.first_name} ${resident.last_name}`.trim()
        : 'Unknown Resident';

      await base44.asServiceRole.entities.SystemAlert.create({
        alert_domain: 'billing',
        alert_type: 'collection_disputed',
        severity: 'critical',
        resident_id: collectionCase.resident_id,
        facility_id: collectionCase.facility_id || null,
        triggered_at: now,
        triggered_by_action: 'collection_effort_disputed',
        grace_period_minutes: 0,
        title: `Collection dispute — ${residentName}`,
        description: `Resident/RP disputed invoice. Reason: ${dispute_reason || 'No reason provided'}. Logged by ${user.email} on ${new Date(now).toLocaleDateString()}.`,
        action_url: `/residents/${collectionCase.resident_id}?tab=billing`,
        escalation_status: 'none',
        context_key: `dispute_${effort.id}`,
        notify_roles: ['app_manager', 'accounting_manager'],
      });
    }

    return Response.json({
      success: true,
      effort,
      collection_case: updatedCase,
      dispute_alert_created: outcome === 'disputed',
    });

  } catch (error) {
    console.error('[logCollectionEffort] Error:', error);
    return Response.json({ error: error.message }, { status: 500 });
  }
});

// ─── Helper function to map action_type to contact_method ───────────────────
function mapActionToMethod(actionType) {
  const methodMap = {
    'called': 'phone',
    'emailed': 'email',
    'sent_letter': 'mail',
    'in_person': 'in_person',
    'ptp_received': 'other',
    'payment_received': 'other',
  };
  return methodMap[actionType] || 'other';
}