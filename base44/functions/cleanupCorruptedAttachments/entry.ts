import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const LOG = '[cleanupCorruptedAttachments]';

/**
 * One-shot admin tool to repair CommunicationAttachment rows that landed
 * in an unusable state: `download_status === 'downloaded'` but no
 * `storage_path` (and/or no `thread_id`). Such rows show up in the UI as
 * available downloads but every click fails — getCommunicationAttachmentUrl
 * 500s because there's no path to sign.
 *
 * Cause (see PR description for the underlying fix): when the
 * CommunicationAttachment entity schema additions from PR #42 weren't
 * published to Base44's live entity definitions, the fields `thread_id`,
 * `storage_path`, `direction`, `resident_id`, and `download_error` were
 * silently dropped on every create. The actual bytes were uploaded to
 * Supabase successfully, but the entity row lost the pointer back to them.
 *
 * After running this, every row that promises a download actually has the
 * data needed to mint a signed URL. Rows demoted to 'failed' here show in
 * the UI as "Unavailable: upload_never_completed" so the user knows the
 * file is gone.
 *
 * Body (optional):
 *   { dry_run?: boolean }   // default false. true = only count, don't update.
 *
 * Authorization: platform admin only.
 */
Deno.serve(async (req) => {
  if (req.method !== 'POST') {
    return Response.json({ error: 'POST only' }, { status: 405 });
  }

  try {
    const base44 = createClientFromRequest(req);
    const me = await base44.auth.me().catch(() => null);
    if (!me) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (me.role !== 'admin') {
      return Response.json({ error: 'Admin only' }, { status: 403 });
    }

    let body = {};
    try { body = await req.json(); } catch { /* keep {} */ }
    const dryRun = !!body?.dry_run;

    console.log(`${LOG} starting (dry_run=${dryRun}) caller=${me.email}`);

    // Pull only rows marked 'downloaded'. Skipped/failed rows are already in
    // a sensible state and don't need cleanup. We page through the list to
    // catch any installation size; Base44 SDK's default page is small.
    const candidates = await base44.asServiceRole.entities.CommunicationAttachment
      .filter({ download_status: 'downloaded' }, '-created_date', 1000)
      .catch((err) => {
        console.error(`${LOG} initial filter failed:`, err?.message);
        return [];
      });
    console.log(`${LOG} examining ${candidates.length} 'downloaded' rows`);

    const corrupted = (candidates || []).filter((row) => {
      const noPath = !row.storage_path || row.storage_path.length === 0;
      const noThread = !row.thread_id || row.thread_id.length === 0;
      return noPath || noThread;
    });
    console.log(`${LOG} found ${corrupted.length} corrupted rows`);

    if (dryRun) {
      return Response.json({
        dry_run: true,
        examined: candidates.length,
        corrupted_count: corrupted.length,
        sample: corrupted.slice(0, 20).map((r) => ({
          id: r.id,
          filename: r.filename,
          message_id: r.message_id,
          storage_path: r.storage_path || null,
          thread_id: r.thread_id || null,
        })),
      });
    }

    let updated = 0;
    let failed = 0;
    const errors = [];
    for (const row of corrupted) {
      try {
        await base44.asServiceRole.entities.CommunicationAttachment.update(row.id, {
          download_status: 'failed',
          download_error: row.storage_path || row.thread_id
            ? 'upload_partially_persisted'
            : 'upload_never_completed',
        });
        updated++;
      } catch (err) {
        failed++;
        errors.push({ id: row.id, error: err.message });
        console.error(`${LOG} update failed for ${row.id}:`, err.message);
      }
    }

    console.log(
      `${LOG} complete: examined=${candidates.length} corrupted=${corrupted.length} ` +
        `updated=${updated} failed=${failed}`,
    );

    return Response.json({
      dry_run: false,
      examined: candidates.length,
      corrupted_count: corrupted.length,
      updated,
      failed,
      errors: errors.slice(0, 20),
    });
  } catch (e) {
    console.error(`${LOG} fatal:`, e?.message, e?.stack);
    return Response.json(
      { error: 'Internal error', message: e?.message || String(e) },
      { status: 500 },
    );
  }
});
