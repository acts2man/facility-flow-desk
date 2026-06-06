/**
 * syncUserFullNameOnUpdate — entity automation
 *
 * Fires on User.update events. Recomputes full_name from first_name +
 * last_name whenever the current full_name is stale or non-matching.
 * Companion to syncUserFullNames (the backfill function).
 *
 * Base44 platform binding (configure manually after deploy):
 *   Admin → Automations → New entity automation
 *     Entity: User
 *     Event: Updated
 *     Function: syncUserFullNameOnUpdate
 *
 * No auth gate — platform invokes via service role.
 *
 * Skip semantics:
 *   - If first_name and last_name are both empty, do nothing (no source to
 *     compute from; preserve existing full_name even if email-derived).
 *   - If computed value equals current full_name, do nothing.
 *   - Otherwise update.
 *
 * Returns: { updated: boolean, new_full_name?: string, reason?: string }
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json();

    const userId = body?.event?.entity_id;
    const userData = body?.data;

    if (!userId || !userData) {
      return Response.json({ updated: false, reason: 'Missing entity_id or data' });
    }

    const first = (userData.first_name || '').trim();
    const last = (userData.last_name || '').trim();

    let computed;
    if (first && last) computed = `${first} ${last}`;
    else if (first) computed = first;
    else if (last) computed = last;
    else {
      return Response.json({ updated: false, reason: 'no first_name or last_name to compute from' });
    }

    const current = (userData.full_name || '').trim();
    if (current === computed) {
      return Response.json({ updated: false, reason: 'full_name already matches' });
    }

    try {
      await base44.asServiceRole.entities.User.update(userId, { full_name: computed });
      console.log(`[syncUserFullNameOnUpdate] ${userData.email || userId}: "${userData.full_name || ''}" → "${computed}"`);
      return Response.json({ updated: true, new_full_name: computed });
    } catch (err) {
      console.warn(`[syncUserFullNameOnUpdate] update failed for ${userId}: ${err?.message}`);
      return Response.json({ updated: false, reason: `update failed: ${err?.message}` }, { status: 500 });
    }
  } catch (error) {
    console.error('[syncUserFullNameOnUpdate] ERROR:', error?.message);
    return Response.json({ error: error?.message || 'Unknown error' }, { status: 500 });
  }
});
