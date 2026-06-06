/**
 * auditBillingProfileCreated
 * Entity automation — fires when a BillingProfile is created.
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
  // Always try to look up the User entity first — event.full_name is the
  // platform-level username (e.g. "reputationanalysts"), NOT the display name.
  // User entity rows hold first_name / last_name which are the real names.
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
  // Try actor email from entity data fields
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
  // Fall back to whatever the event object carries (platform username as last resort)
  const directName = nameFromUser(eventOrUser);
  if (directName) return directName;
  return `Automation: ${functionName}`;
}
// ─── END SYNCED HELPER ──────────────────────────────────────────────────

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json();

    const profile = body?.data;
    const profileId = body?.event?.entity_id;

    if (!profileId || !profile?.resident_id) {
      return Response.json({ skipped: true, reason: 'Missing profileId or resident_id' });
    }

    const performed_by = await resolveActor(base44, body?.event, 'auditBillingProfileCreated', body);

    await base44.asServiceRole.entities.BillingAuditLog.create({
      resident_id: profile.resident_id,
      entity_type: 'BillingProfile',
      entity_id: profileId,
      action: 'created',
      field_changes: JSON.stringify({
        payer_name: profile.payer_name,
        rate_amount: profile.rate_amount,
        rate_type: profile.rate_type,
        start_date: profile.start_date,
        status: profile.status,
      }),
      performed_by,
      performed_at: new Date().toISOString(),
      notes: `Billing profile created for ${profile.payer_name} at rate $${profile.rate_amount}/${profile.rate_type || 'month'}`,
    });

    console.log(`[auditBillingProfileCreated] ✓ Profile ${profileId} — ${profile.payer_name} — by ${performed_by}`);
    return Response.json({ success: true });
  } catch (error) {
    console.error('[auditBillingProfileCreated] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});