/**
 * auditInvoiceStatusChanged
 * Entity automation — fires when an AccountingInvoice is updated.
 * Only writes audit log when the status field changes.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

// ─── SYNCED FROM base44/_shared/resolveActor.ts ─────────────────────────
function nameFromUser(user) {
  if (!user) return null;
  const composed = `${user.first_name || ''} ${user.last_name || ''}`.trim();
  if (composed) return composed;
  if (user.display_name && String(user.display_name).trim()) return String(user.display_name).trim();
  if (user.full_name && String(user.full_name).trim()) return String(user.full_name).trim();
  if (user.name && String(user.name).trim()) return String(user.name).trim();
  if (user.id) return `Unknown User (${String(user.id).slice(0, 8)})`;
  return null;
}
async function resolveActor(base44, eventOrUser, functionName, body) {
  // Always look up User entity first — event.full_name is the platform username, not display name.
  const userId = eventOrUser?.user_id || eventOrUser?.actor_id || eventOrUser?.triggered_by_user_id;
  if (userId) {
    try {
      const users = await base44.asServiceRole.entities.User.filter({ id: userId });
      if (users && users.length > 0) {
        const name = nameFromUser(users[0]);
        if (name) return name;
      }
    } catch { /* fall through */ }
  }
  const actorEmail = body?.data?.updated_by || body?.data?.last_modified_by || body?.data?.modified_by || body?.data?.created_by || body?.data?.last_edited_by;
  if (actorEmail && typeof actorEmail === 'string' && actorEmail.includes('@')) {
    try {
      const users = await base44.asServiceRole.entities.User.filter({ email: actorEmail });
      if (users && users.length > 0) {
        const name = nameFromUser(users[0]);
        if (name) return name;
      }
    } catch { /* fall through */ }
  }
  const directName = nameFromUser(eventOrUser);
  if (directName) return directName;
  return `Automation: ${functionName}`;
}
// ─── END SYNCED HELPER ──────────────────────────────────────────────────

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json();

    const invoice = body?.data;
    const oldInvoice = body?.old_data;
    const changedFields = body?.changed_fields || [];
    const invoiceId = body?.event?.entity_id;

    if (!invoiceId || !invoice?.resident_id) {
      return Response.json({ skipped: true, reason: 'Missing invoiceId or resident_id' });
    }

    if (!changedFields.includes('status')) {
      return Response.json({ skipped: true, reason: 'status field did not change' });
    }

    const oldStatus = oldInvoice?.status ?? 'unknown';
    const newStatus = invoice.status;

    if (oldStatus === newStatus) {
      return Response.json({ skipped: true, reason: 'status unchanged' });
    }

    const description = `Invoice ${invoice.number} status changed: ${oldStatus} → ${newStatus}`;

    const performed_by = await resolveActor(base44, body?.event, 'auditInvoiceStatusChanged', body);

    // Store field_changes as flat strings so the display renderer doesn't have
    // to special-case before/after objects (those previously produced
    // "[object Object]"). Drop billing_profile_id — the notes line already
    // names the invoice and the display layer resolves billing_profile_id
    // for historical entries that still contain it.
    await base44.asServiceRole.entities.BillingAuditLog.create({
      resident_id: invoice.resident_id,
      entity_type: 'Invoice',
      entity_id: invoiceId,
      action: 'status_change',
      field_changes: JSON.stringify({
        status: `${oldStatus} → ${newStatus}`,
        number: invoice.number,
      }),
      performed_by,
      performed_at: new Date().toISOString(),
      notes: description,
    });

    console.log(`[auditInvoiceStatusChanged] ✓ Invoice ${invoice.number}: ${oldStatus} → ${newStatus}`);
    return Response.json({ success: true });
  } catch (error) {
    console.error('[auditInvoiceStatusChanged] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});