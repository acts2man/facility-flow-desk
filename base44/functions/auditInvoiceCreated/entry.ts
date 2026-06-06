/**
 * auditInvoiceCreated
 * Entity automation — fires when an AccountingInvoice is created.
 * Writes a BillingAuditLog entry.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

// ─── SYNCED FROM base44/_shared/resolveActor.ts ─────────────────────────
// Keep in sync with the canonical source. Base44 Deno cannot cross-import.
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
    const invoiceId = body?.event?.entity_id;

    if (!invoiceId || !invoice?.resident_id) {
      return Response.json({ skipped: true, reason: 'Missing invoiceId or resident_id' });
    }

    // Skip credit memos, write-offs, voids — they have their own audit paths
    if (['credit_memo', 'write_off', 'void'].includes(invoice.invoice_type)) {
      return Response.json({ skipped: true, reason: `invoice_type=${invoice.invoice_type} — not audited here` });
    }

    const description = `Invoice ${invoice.number} created | ${invoice.period_start} to ${invoice.period_end} | $${invoice.total}`;

    const performed_by = await resolveActor(base44, body?.event, 'auditInvoiceCreated', body);

    await base44.asServiceRole.entities.BillingAuditLog.create({
      resident_id: invoice.resident_id,
      entity_type: 'Invoice',
      entity_id: invoiceId,
      action: 'created',
      field_changes: JSON.stringify({
        number: invoice.number,
        period_start: invoice.period_start,
        period_end: invoice.period_end,
        total: invoice.total,
        status: invoice.status,
        delivery_status: invoice.delivery_status,
        billing_profile_id: invoice.billing_profile_id,
      }),
      performed_by,
      performed_at: new Date().toISOString(),
      notes: description,
    });

    console.log(`[auditInvoiceCreated] ✓ Invoice ${invoice.number} (${invoiceId})`);
    return Response.json({ success: true });
  } catch (error) {
    console.error('[auditInvoiceCreated] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});