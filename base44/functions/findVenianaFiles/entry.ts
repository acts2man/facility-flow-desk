import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';
import { createClient } from 'npm:@supabase/supabase-js@2.47.0';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
const SUPABASE_KEY = Deno.env.get('SUPABASE_KEY');
const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

const BUCKET = 'Abounding Peace Elderly Care II';
const STAFF_ID = '69cee11959760fb230441dbc';
const CARE_HOME_SLUG = 'abounding-peace-elderly-care-ii';

Deno.serve(async (req) => {
  const base44 = createClientFromRequest(req);
  const user = await base44.auth.me();
  if (!user || user.role !== 'admin') return Response.json({ error: 'Forbidden' }, { status: 403 });

  const body = await req.json().catch(() => ({}));
  const doMigrate = body.migrate === true;
  const fileIds = body.fileIds; // optional: specific CareHomeFile IDs to reassign

  // If specific IDs provided, just reassign those
  if (fileIds && Array.isArray(fileIds) && fileIds.length > 0) {
    let updated = 0;
    for (const id of fileIds) {
      await base44.entities.CareHomeFile.update(id, {
        primary_entity_name: 'Veniana Banuve',
        primary_entity_id: STAFF_ID,
        primary_entity_type: 'staff',
        match_confidence: 'high',
        review_status: 'classified',
      });
      updated++;
    }
    return Response.json({ success: true, updated });
  }

  // List all files in the Supabase bucket
  const { data: files, error } = await supabase.storage.from(BUCKET).list('', { limit: 500 });
  if (error) return Response.json({ error: error.message }, { status: 500 });

  // Filter for Veniana-related filenames
  const veniana = (files || []).filter(f => {
    const n = f.name.toLowerCase();
    return n.includes('veniana') || n.includes('banuve');
  });

  console.log(`Total files in bucket: ${files?.length}, Veniana matches: ${veniana.length}`);
  console.log('Veniana files:', veniana.map(f => f.name));

  if (!doMigrate) {
    return Response.json({
      totalInBucket: files?.length,
      venianaMatches: veniana.length,
      files: veniana.map(f => ({
        name: f.name,
        size: f.metadata?.size,
        url: `${SUPABASE_URL}/storage/v1/object/public/${encodeURIComponent(BUCKET)}/${encodeURIComponent(f.name)}`,
      })),
    });
  }

  // Create CareHomeFile records for each matched file
  const created = [];
  for (const f of veniana) {
    const fileUrl = `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${f.name}`;
    const contentType = f.name.endsWith('.pdf') ? 'application/pdf'
      : f.name.match(/\.(jpg|jpeg)$/i) ? 'image/jpeg'
      : f.name.endsWith('.png') ? 'image/png'
      : 'application/octet-stream';

    // Check if already exists
    const existing = await base44.entities.CareHomeFile.filter({ file_name: f.name, care_home_slug: CARE_HOME_SLUG });
    if (existing.length > 0) {
      // Update existing to link to Veniana
      await base44.entities.CareHomeFile.update(existing[0].id, {
        primary_entity_name: 'Veniana Banuve',
        primary_entity_id: STAFF_ID,
        primary_entity_type: 'staff',
        match_confidence: 'high',
        review_status: 'classified',
      });
      created.push({ action: 'updated', fileName: f.name, id: existing[0].id });
    } else {
      // Create new record
      const rec = await base44.entities.CareHomeFile.create({
        care_home_name: 'Abounding Peace Elderly Care II',
        care_home_slug: CARE_HOME_SLUG,
        primary_entity_type: 'staff',
        primary_entity_id: STAFF_ID,
        primary_entity_name: 'Veniana Banuve',
        match_confidence: 'high',
        section_name: 'Staff',
        section_slug: 'staff',
        card_title_or_source_group: 'Veniana Banuve - Staff Documents',
        file_name: f.name,
        file_type: contentType,
        file_url: fileUrl,
        original_url: fileUrl,
        storage_path: `${BUCKET}/${f.name}`,
        source: 'trello-migrated',
        review_status: 'classified',
      });
      created.push({ action: 'created', fileName: f.name, id: rec.id });
    }
  }

  return Response.json({ success: true, processed: created.length, details: created });
});