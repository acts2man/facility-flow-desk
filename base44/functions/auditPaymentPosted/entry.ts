/**
 * auditPaymentPosted
 * Entity automation — fires when an AccountingPayment is created.
 * Writes a BillingAuditLog entry.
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

    const payment = body?.data;
    const paymentId = body?.event?.entity_id;

    if (!paymentId || !payment?.resident_id) {
      return Response.json({ skipped: true, reason: 'Missing paymentId or resident_id' });
    }

    const method = payment.payment_method || 'unspecified';
    const amount = payment.amount ?? 0;
    const description = `Payment of $${amount} posted via ${method}`;

    const performed_by = await resolveActor(base44, body?.event, 'auditPaymentPosted', body);

    await base44.asServiceRole.entities.BillingAuditLog.create({
      resident_id: payment.resident_id,
      entity_type: 'Payment',
      entity_id: paymentId,
      action: 'paid',
      field_changes: JSON.stringify({
        amount: payment.amount,
        payment_method: method,
        invoice_id: payment.invoice_id || null,
        payment_date: payment.payment_date || null,
      }),
      performed_by,
      performed_at: new Date().toISOString(),
      notes: description,
    });

    console.log(`[auditPaymentPosted] ✓ Payment ${paymentId} — $${amount} via ${method}`);
    return Response.json({ success: true });
  } catch (error) {
    console.error('[auditPaymentPosted] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});