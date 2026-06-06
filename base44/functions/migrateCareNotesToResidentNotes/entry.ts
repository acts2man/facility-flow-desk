/**
 * migrateCareNotesToResidentNotes  (one-time, idempotent, admin-only)
 *
 * Copies legacy CareNote records forward into the new ResidentNote entity.
 * Nothing is deleted from CareNote.
 *
 * Type mapping (per product decision):
 *   care          -> care
 *   communication -> internal, body prefixed "[migrated from legacy communication] "
 *   internal      -> internal
 *   (anything else) -> internal (defensive)
 *
 * Idempotency: each created ResidentNote carries source_care_note_id. A CareNote
 * that already has a matching ResidentNote is skipped. Safe to re-run.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const COMM_PREFIX = '[migrated from legacy communication] ';

function mapType(legacyType) {
  if (legacyType === 'care') return { note_type: 'care', prefix: '' };
  if (legacyType === 'communication') return { note_type: 'internal', prefix: COMM_PREFIX };
  if (legacyType === 'internal') return { note_type: 'internal', prefix: '' };
  return { note_type: 'internal', prefix: '' };
}

async function resolveFunctionalRole(base44, userId) {
  if (!userId) return null;
  try {
    const fa = await base44.asServiceRole.entities.FunctionalAssignment.filter({ user_id: userId });
    return fa?.[0]?.assigned_role ?? null;
  } catch { return null; }
}

async function deriveLlcId(base44, residentId, facilityCache) {
  try {
    const assignments = await base44.asServiceRole.entities.Assignment.filter({ resident_id: residentId });
    const active = (assignments || []).find(a => a.status === 'active') || (assignments || [])[0];
    if (!active) return null;
    const facilityId = active.facility_id;
    if (!facilityId) return null;
    if (facilityCache.has(facilityId)) return facilityCache.get(facilityId);
    const facility = await base44.asServiceRole.entities.Facility.filter({ id: facilityId }).then(r => r[0]).catch(() => null);
    const llc = facility?.llc_id ?? null;
    facilityCache.set(facilityId, llc);
    return llc;
  } catch { return null; }
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user || user.role !== 'admin') {
      return Response.json({ error: 'Admin access required' }, { status: 403 });
    }

    const stats = { total: 0, migrated: 0, skipped_existing: 0, by_type: {} };
    const facilityCache = new Map();
    const roleCache = new Map();

    const careNotes = await base44.asServiceRole.entities.CareNote.list('-created_date', 100000).catch(() => []);
    stats.total = careNotes.length;

    // Pre-load already-migrated source ids to keep this O(n).
    const existingResidentNotes = await base44.asServiceRole.entities.ResidentNote
      .filter({}, '-created_date', 100000).catch(() => []);
    const migratedSourceIds = new Set(
      (existingResidentNotes || []).map(n => n.source_care_note_id).filter(Boolean)
    );

    for (const cn of careNotes) {
      if (migratedSourceIds.has(cn.id)) { stats.skipped_existing++; continue; }

      const { note_type, prefix } = mapType(cn.note_type);
      stats.by_type[cn.note_type || 'unknown'] = (stats.by_type[cn.note_type || 'unknown'] || 0) + 1;

      // Resolve author role (created_by is freeform; only resolves if it's a user id).
      let authorRole = null;
      const authorUserId = cn.created_by || null;
      if (authorUserId) {
        if (roleCache.has(authorUserId)) authorRole = roleCache.get(authorUserId);
        else { authorRole = await resolveFunctionalRole(base44, authorUserId); roleCache.set(authorUserId, authorRole); }
      }

      const llcId = await deriveLlcId(base44, cn.resident_id, facilityCache);

      const payload = {
        resident_id: cn.resident_id,
        llc_id: llcId,
        note_type,
        body: `${prefix}${cn.note_text || ''}`,
        author_user_id: authorUserId,
        author_role: authorRole,
        pinned: false,
        attachments: [],
        thread: [],
        source_care_note_id: cn.id,
      };
      // Best-effort preserve original timestamp (ignored by platform if unsupported).
      if (cn.created_date) payload.created_date = cn.created_date;

      await base44.asServiceRole.entities.ResidentNote.create(payload);
      migratedSourceIds.add(cn.id);
      stats.migrated++;
    }

    return Response.json({
      success: true,
      stats,
      message: `Migrated ${stats.migrated} CareNotes (${stats.skipped_existing} already migrated, ${stats.total} scanned).`,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
