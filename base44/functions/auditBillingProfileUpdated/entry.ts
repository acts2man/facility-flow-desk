/**
 * auditBillingProfileUpdated
 * Entity automation — fires when a BillingProfile is updated.
 * Only writes audit log when meaningful billing fields change.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

// ─── SYNCED FROM base44/_shared/resolveActor.ts ─────────────────────────
// Keep in sync with the canonical source. Base44 Deno cannot cross-import.
function nameFromUser(user) {
  if (!user) return null;
  // Prefer first_name + last_name — full_name is often the platform username (e.g. "reputationanalysts")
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

const MEANINGFUL_FIELDS = [
  'rate_amount', 'billing_active', 'recurring_enabled',
  'status', 'start_date', 'end_date', 'next_invoice_date',
];

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json();

    // TEMPORARY DIAGNOSTIC — verify which actor-bearing fields Base44 actually
    // populates on the entity-event body. Remove once resolveActor's lookup
    // chain is confirmed to match real payloads. See PR description.
    try {
      console.log('[auditBillingProfileUpdated] DIAGNOSTIC body shape:', JSON.stringify({
        event_keys: body?.event ? Object.keys(body.event) : null,
        data_actor_fields: body?.data ? {
          created_by: body.data.created_by,
          updated_by: body.data.updated_by,
          last_modified_by: body.data.last_modified_by,
          modified_by: body.data.modified_by,
          last_edited_by: body.data.last_edited_by,
        } : null,
        body_top_keys: Object.keys(body || {}),
      }));
    } catch { /* non-fatal */ }

    const profile = body?.data;
    const oldProfile = body?.old_data;
    const changedFields = body?.changed_fields || [];
    const profileId = body?.event?.entity_id;

    if (!profileId || !profile?.resident_id) {
      return Response.json({ skipped: true, reason: 'Missing profileId or resident_id' });
    }

    // Only proceed if at least one meaningful field changed
    const meaningfulChanges = changedFields.filter(f => MEANINGFUL_FIELDS.includes(f));
    if (meaningfulChanges.length === 0) {
      return Response.json({ skipped: true, reason: 'No meaningful billing fields changed' });
    }

    // Build before/after diff as flat "X → Y" strings (the display renderer
    // does not unwrap before/after objects, which previously surfaced as
    // "[object Object]"). Null/undefined render as "(none)" for readability.
    const renderValue = (v) => {
      if (v === null || v === undefined) return "(none)";
      if (typeof v === "object") {
        try { return JSON.stringify(v); } catch { return String(v); }
      }
      return String(v);
    };
    const diff = {};
    for (const field of meaningfulChanges) {
      const before = renderValue(oldProfile?.[field]);
      const after = renderValue(profile[field]);
      diff[field] = `${before} → ${after}`;
    }

    const description = `Profile updated — changed fields: ${meaningfulChanges.join(', ')}`;

    const performed_by = await resolveActor(base44, body?.event, 'auditBillingProfileUpdated', body);

    await base44.asServiceRole.entities.BillingAuditLog.create({
      resident_id: profile.resident_id,
      entity_type: 'BillingProfile',
      entity_id: profileId,
      action: 'edited',
      field_changes: JSON.stringify(diff),
      performed_by,
      performed_at: new Date().toISOString(),
      notes: description,
    });

    console.log(`[auditBillingProfileUpdated] ✓ Profile ${profileId} — ${meaningfulChanges.join(', ')}`);
    return Response.json({ success: true, changed_fields: meaningfulChanges });
  } catch (error) {
    console.error('[auditBillingProfileUpdated] ERROR:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});