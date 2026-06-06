/**
 * syncUserFullNames — backfill / one-shot cleanup
 *
 * Reads every User entity row and recomputes the User.full_name field
 * from `${first_name} ${last_name}` whenever the current full_name does
 * not match. Base44 auto-populates full_name with the email username at
 * signup (e.g., "reputationanalysts", "bookkeeping.department02"), but
 * never updates it when the operator later fills in first_name /
 * last_name during profile completion. This function fixes existing
 * rows; pair it with syncUserFullNameOnUpdate for ongoing sync.
 *
 * Admin-gated. Invoke with body `{}` from the Functions page.
 *
 * Returns:
 *   {
 *     audit_at, summary: { total_users, already_correct, updated,
 *       skipped_no_name, failed },
 *     updated_users: [{ id, email, old_full_name, new_full_name }],
 *     skipped_users: [{ id, email, reason }]
 *   }
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

function computeExpectedFullName(user) {
  const first = (user.first_name || '').trim();
  const last = (user.last_name || '').trim();
  if (first && last) return `${first} ${last}`;
  if (first) return first;
  if (last) return last;
  return null;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    // Admin gate
    let user;
    try { user = await base44.auth.me(); } catch { user = null; }
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (user?.role !== 'admin') {
      return Response.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
    }

    const allUsers = await base44.asServiceRole.entities.User.list();

    let alreadyCorrect = 0;
    let updated = 0;
    let skippedNoName = 0;
    let failed = 0;
    const updatedUsers = [];
    const skippedUsers = [];
    const failedUsers = [];

    for (const u of allUsers || []) {
      const expected = computeExpectedFullName(u);

      if (!expected) {
        skippedNoName++;
        skippedUsers.push({
          id: u.id,
          email: u.email,
          reason: 'no first_name or last_name populated',
        });
        continue;
      }

      const current = (u.full_name || '').trim();
      if (current === expected) {
        alreadyCorrect++;
        continue;
      }

      try {
        // Update entity record
        await base44.asServiceRole.entities.User.update(u.id, { full_name: expected });
        // Update platform auth identity via the updateUserName function which has the right context
        await base44.asServiceRole.functions.invoke('updateUserName', {
          userId: u.id,
          firstName: (u.first_name || '').trim(),
          lastName: (u.last_name || '').trim(),
          fullName: expected,
        });
        updated++;
        updatedUsers.push({
          id: u.id,
          email: u.email,
          old_full_name: u.full_name || null,
          new_full_name: expected,
        });
        console.log(`[syncUserFullNames] ${u.email}: "${u.full_name || ''}" → "${expected}"`);
      } catch (err) {
        failed++;
        failedUsers.push({ id: u.id, email: u.email, error: err?.message || String(err) });
        console.warn(`[syncUserFullNames] failed for ${u.email}: ${err?.message}`);
      }
    }

    return Response.json({
      audit_at: new Date().toISOString(),
      summary: {
        total_users: (allUsers || []).length,
        already_correct: alreadyCorrect,
        updated,
        skipped_no_name: skippedNoName,
        failed,
      },
      updated_users: updatedUsers,
      skipped_users: skippedUsers,
      failed_users: failedUsers,
    });
  } catch (error) {
    console.error('[syncUserFullNames] FATAL:', error?.message);
    return Response.json({ error: error?.message || 'Unknown error' }, { status: 500 });
  }
});