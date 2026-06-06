import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';
import { createClient } from 'npm:@supabase/supabase-js@2.39.3';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
const SUPABASE_KEY = Deno.env.get('SUPABASE_KEY');
const BUCKET = 'Abounding Peace Elderly Care II';

function buildDestRelPath(file) {
  const section = file.section_slug || 'other';
  const entityName = file.primary_entity_name;
  const entityType = file.primary_entity_type;
  const fileName = file.file_name;

  if ((entityType === 'staff' || entityType === 'resident') && entityName && entityName !== file.care_home_name) {
    const safeEntityName = entityName.replace(/[^a-zA-Z0-9 _\-().]/g, '_').trim();
    return `${section}/${safeEntityName}/${fileName}`;
  }
  return `${section}/${fileName}`;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (user.role !== 'admin') return Response.json({ error: 'Admin only' }, { status: 403 });

    const body = await req.json().catch(() => ({}));
    const dryRun = body.dry_run === true;
    const careHomeSlug = body.care_home_slug || 'abounding-peace-elderly-care-ii';
    const batchOffset = body.offset || 0;
    const batchSize = body.batch_size || 25;

    const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

    const allFiles = await base44.asServiceRole.entities.CareHomeFile.filter({ care_home_slug: careHomeSlug });
    console.log(`Total: ${allFiles.length}, offset=${batchOffset}, batchSize=${batchSize}`);

    const batch = allFiles.slice(batchOffset, batchOffset + batchSize);

    const results = [];
    let moved = 0;
    let skipped = 0;
    let failed = 0;

    for (const file of batch) {
      if (!file.storage_path || !file.file_name) {
        results.push({ file_name: file.file_name, status: 'skipped', reason: 'missing fields' });
        skipped++;
        continue;
      }

      const destRelPath = buildDestRelPath(file);
      const destFullPath = `${BUCKET}/${destRelPath}`;

      const currentRelPath = file.storage_path.startsWith(`${BUCKET}/`)
        ? file.storage_path.slice(`${BUCKET}/`.length)
        : file.storage_path;

      // DB already has correct path — nothing to do
      if (currentRelPath === destRelPath) {
        results.push({ file_name: file.file_name, status: 'skipped', reason: 'DB already correct' });
        skipped++;
        continue;
      }

      // DB has stale path. Check if file exists at destination already (moved during prior run)
      const destFolder = destRelPath.includes('/') ? destRelPath.substring(0, destRelPath.lastIndexOf('/')) : '';
      const { data: destList } = await supabase.storage.from(BUCKET).list(destFolder, { search: file.file_name });
      const existsAtDest = (destList || []).some(f => f.name === file.file_name);

      if (existsAtDest) {
        // File is already at destination — just update DB record
        if (dryRun) {
          results.push({ file_name: file.file_name, status: 'would_update_db', dest: destRelPath });
          moved++;
        } else {
          const { data: urlData } = supabase.storage.from(BUCKET).getPublicUrl(destRelPath);
          await base44.asServiceRole.entities.CareHomeFile.update(file.id, {
            storage_path: destFullPath,
            file_url: urlData.publicUrl,
            original_url: urlData.publicUrl,
          });
          // Remove old file if still exists at old path
          const { data: oldList } = await supabase.storage.from(BUCKET).list(
            currentRelPath.includes('/') ? currentRelPath.substring(0, currentRelPath.lastIndexOf('/')) : '',
            { search: file.file_name }
          );
          const stillAtOld = (oldList || []).some(f => f.name === file.file_name);
          if (stillAtOld && currentRelPath !== destRelPath) {
            await supabase.storage.from(BUCKET).remove([currentRelPath]);
          }
          results.push({ file_name: file.file_name, status: 'db_updated', dest: destRelPath });
          moved++;
        }
        continue;
      }

      // File NOT at destination — need to download from old path and upload to new path
      const { data: downloadData, error: downloadError } = await supabase.storage
        .from(BUCKET)
        .download(currentRelPath);

      if (downloadError) {
        // Try root-level fallback
        const { data: rootData, error: rootError } = await supabase.storage
          .from(BUCKET)
          .download(file.file_name);

        if (rootError) {
          console.error(`Cannot find "${file.file_name}": ${rootError.message}`);
          results.push({ file_name: file.file_name, status: 'failed', reason: 'not found anywhere' });
          failed++;
          continue;
        }

        if (dryRun) {
          results.push({ file_name: file.file_name, status: 'would_move_from_root', to: destRelPath });
          moved++;
          continue;
        }

        const { error: uploadErr } = await supabase.storage.from(BUCKET).upload(destRelPath, rootData, {
          contentType: file.file_type || 'application/octet-stream',
          upsert: true,
        });
        if (uploadErr) { results.push({ file_name: file.file_name, status: 'failed', reason: uploadErr.message }); failed++; continue; }
        await supabase.storage.from(BUCKET).remove([file.file_name]);
        const { data: urlData } = supabase.storage.from(BUCKET).getPublicUrl(destRelPath);
        await base44.asServiceRole.entities.CareHomeFile.update(file.id, {
          storage_path: destFullPath,
          file_url: urlData.publicUrl,
          original_url: urlData.publicUrl,
        });
        results.push({ file_name: file.file_name, status: 'moved_from_root', to: destRelPath });
        moved++;
        continue;
      }

      if (dryRun) {
        results.push({ file_name: file.file_name, status: 'would_move', from: currentRelPath, to: destRelPath });
        moved++;
        continue;
      }

      const { error: uploadError } = await supabase.storage.from(BUCKET).upload(destRelPath, downloadData, {
        contentType: file.file_type || 'application/octet-stream',
        upsert: true,
      });
      if (uploadError) { results.push({ file_name: file.file_name, status: 'failed', reason: uploadError.message }); failed++; continue; }

      if (currentRelPath !== destRelPath) {
        await supabase.storage.from(BUCKET).remove([currentRelPath]);
      }

      const { data: publicUrlData } = supabase.storage.from(BUCKET).getPublicUrl(destRelPath);
      await base44.asServiceRole.entities.CareHomeFile.update(file.id, {
        storage_path: destFullPath,
        file_url: publicUrlData.publicUrl,
        original_url: publicUrlData.publicUrl,
      });

      results.push({ file_name: file.file_name, status: 'moved', from: currentRelPath, to: destRelPath });
      moved++;
    }

    const hasMore = (batchOffset + batchSize) < allFiles.length;

    return Response.json({
      success: true,
      dry_run: dryRun,
      total: allFiles.length,
      batch_processed: batch.length,
      offset: batchOffset,
      next_offset: hasMore ? batchOffset + batchSize : null,
      has_more: hasMore,
      moved,
      skipped,
      failed,
      results,
    });
  } catch (error) {
    console.error('reorganizeSupabaseFiles error:', error);
    return Response.json({ error: error.message }, { status: 500 });
  }
});