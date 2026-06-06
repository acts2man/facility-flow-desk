/**
 * backfillUserDepartments
 *
 * One-time migration: copy each User's legacy `department` (string) into
 * the new `departments` array. Idempotent — users that already have a
 * non-empty `departments` array are skipped.
 *
 * Run once after deploy:
 *   POST /functions/backfillUserDepartments
 *   Optional body: { dry_run: true }  — log what would change without writing.
 *
 * Admin / app_manager / executive_director only.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const me = await base44.auth.me();
    if (!me) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    if (me.role !== 'admin') {
      const assignments = await base44.asServiceRole.entities.FunctionalAssignment.filter({
        user_email: me.email,
      });
      const functionalRole = assignments?.[0]?.assigned_role || null;
      const allowed = ['app_manager', 'executive_director'];
      if (!allowed.includes(functionalRole)) {
        return Response.json({ error: 'Forbidden' }, { status: 403 });
      }
    }

    const body = await req.json().catch(() => ({}));
    const dryRun = body?.dry_run === true;

    const users = await base44.asServiceRole.entities.User.list('-created_date', 1000);

    const summary = {
      total: users.length,
      already_migrated: 0,
      backfilled: 0,
      no_department: 0,
      changes: [] as Array<{ id: string; email: string; from: string | null; to: string[] }>,
      dry_run: dryRun,
    };

    for (const u of users) {
      const hasDepartments = Array.isArray(u.departments) && u.departments.length > 0;
      if (hasDepartments) {
        summary.already_migrated++;
        continue;
      }

      if (!u.department) {
        summary.no_department++;
        continue;
      }

      const next = [u.department];
      summary.changes.push({
        id: u.id,
        email: u.email,
        from: u.department,
        to: next,
      });

      if (!dryRun) {
        await base44.asServiceRole.entities.User.update(u.id, {
          departments: next,
          // Keep `department` as departments[0] for backwards compat. It's
          // already that value here, but we re-write to make the invariant
          // explicit and to handle any callers that overwrote it.
          department: next[0],
        });
      }

      summary.backfilled++;
    }

    console.log('[backfillUserDepartments]', JSON.stringify(summary));
    return Response.json({ success: true, ...summary });
  } catch (err) {
    console.error('[backfillUserDepartments] failed:', err);
    return Response.json({ error: err.message }, { status: 500 });
  }
});
