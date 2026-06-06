/**
 * resolveSnoozeApproval
 *
 * A manager grants or denies a ManagerApprovalRequest. On grant, the linked
 * follow-up gets manager_approval_granted = true, which permits exactly one more
 * snooze (the 4->5 transition) via snoozeFollowUp. The requester is notified
 * (SystemAlert only).
 *
 * Authorization: the acting user must be the routed manager (manager_user_id),
 * hold the request's manager_role, or be app_manager / executive_director.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

async function resolveFunctionalRole(base44, userId) {
  if (!userId) return null;
  try {
    const fa = await base44.asServiceRole.entities.FunctionalAssignment.filter({ user_id: userId });
    return fa?.[0]?.assigned_role ?? null;
  } catch { return null; }
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Not authenticated' }, { status: 401 });

    const body = await req.json();
    const { request_id, decision } = body || {};
    if (!request_id) return Response.json({ error: 'request_id required' }, { status: 400 });
    if (decision !== 'granted' && decision !== 'denied') {
      return Response.json({ error: 'decision must be "granted" or "denied"' }, { status: 400 });
    }

    const request = await base44.asServiceRole.entities.ManagerApprovalRequest.filter({ id: request_id }).then(r => r[0]);
    if (!request) return Response.json({ error: 'Approval request not found' }, { status: 404 });
    if (request.status !== 'pending') {
      return Response.json({ error: `Request already ${request.status}` }, { status: 409 });
    }

    // Authorization.
    const actingRole = await resolveFunctionalRole(base44, user.id);
    const authorized =
      (request.manager_user_id && user.id === request.manager_user_id) ||
      (request.manager_role && actingRole === request.manager_role) ||
      actingRole === 'app_manager' ||
      actingRole === 'executive_director';
    if (!authorized) {
      return Response.json({ error: 'Forbidden: not the designated manager' }, { status: 403 });
    }

    const nowIso = new Date().toISOString();
    await base44.asServiceRole.entities.ManagerApprovalRequest.update(request_id, {
      status: decision,
      resolved_by_user_id: user.id,
      resolved_at: nowIso,
    });

    const followUp = await base44.asServiceRole.entities.NoteFollowUp.filter({ id: request.follow_up_id }).then(r => r[0]).catch(() => null);

    if (decision === 'granted' && followUp) {
      await base44.asServiceRole.entities.NoteFollowUp.update(request.follow_up_id, {
        manager_approval_granted: true,
        manager_approver_user_id: user.id,
      });
    }

    // Notify the requester (SystemAlert only).
    if (request.requested_by_user_id && followUp) {
      const actionUrl = `/residents/${followUp.resident_id}?tab=notes&note=${followUp.note_id}`;
      try {
        await base44.asServiceRole.entities.SystemAlert.create({
          alert_domain: 'notes',
          alert_type: 'follow_up_snooze_approval_resolved',
          severity: 'info',
          resident_id: followUp.resident_id,
          llc_id: followUp.llc_id || null,
          assigned_to_user_id: request.requested_by_user_id,
          triggered_at: nowIso,
          triggered_by_action: 'resolveSnoozeApproval',
          title: decision === 'granted' ? 'Snooze approval granted' : 'Snooze approval denied',
          description: decision === 'granted'
            ? 'Your manager approved one additional snooze for this follow-up.'
            : 'Your manager denied the additional snooze. Please complete or reassign the follow-up.',
          action_url: actionUrl,
          context_key: `followup_snooze_approval_resolved_${request.follow_up_id}`,
          source_entity_type: 'ManagerApprovalRequest',
          source_entity_id: request_id,
        });
      } catch (_) { /* non-blocking */ }
    }

    return Response.json({ success: true, decision });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
