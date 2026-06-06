import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';
import { createClient } from 'npm:@supabase/supabase-js@2.47.0';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
const SUPABASE_KEY = Deno.env.get('SUPABASE_KEY');
const TRELLO_API_KEY = Deno.env.get('TRELLO_API_KEY');
const TRELLO_API_TOKEN = Deno.env.get('TRELLO_API_TOKEN');
const BUCKET_NAME = 'crm-files';

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

// Detect Trello URLs in text
function detectTrelloUrls(text) {
  if (!text) return [];
  const trelloPatterns = [
    /https:\/\/trello\.com\/.*?\/(.*?)\/attachments\/[^\s"'<>]*/gi,
    /https:\/\/trello-attachments\.s3\.amazonaws\.com\/[^\s"'<>]*/gi,
    /https:\/\/[a-z0-9-]+\.trello\.com\/[^\s"'<>]*/gi,
  ];
  const urls = new Set();
  trelloPatterns.forEach(pattern => {
    const matches = text.matchAll(pattern);
    for (const match of matches) {
      urls.add(match[0]);
    }
  });
  return Array.from(urls);
}

// Download file from Trello (with API key auth)
async function downloadTrelloFile(url) {
  try {
    // Try both auth methods: query params AND Authorization header (OAuth)
    const authUrl = new URL(url);
    authUrl.searchParams.set('key', TRELLO_API_KEY);
    authUrl.searchParams.set('token', TRELLO_API_TOKEN);

    const response = await fetch(authUrl.toString(), {
      redirect: 'follow',
      headers: {
        'Accept': '*/*',
        'Authorization': `OAuth oauth_consumer_key="${TRELLO_API_KEY}", oauth_token="${TRELLO_API_TOKEN}"`,
      }
    });
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      const msg = `HTTP ${response.status} for ${authUrl.toString().slice(0, 100)}: ${body.slice(0, 300)}`;
      console.error('Trello download error:', msg);
      throw new Error(msg);
    }
    console.log('Download success, content-type:', response.headers.get('content-type'), 'size:', response.headers.get('content-length'));
    const buffer = await response.arrayBuffer();
    const contentType = response.headers.get('content-type') || 'application/octet-stream';
    return { buffer, contentType, size: buffer.byteLength };
  } catch (err) {
    throw new Error(`Download failed: ${err.message}`);
  }
}

// Extract filename from URL
function getFilenameFromUrl(url) {
  try {
    const urlObj = new URL(url);
    let filename = urlObj.pathname.split('/').pop() || 'attachment';
    filename = decodeURIComponent(filename);
    if (!filename.includes('.')) filename += '.bin';
    return filename.substring(0, 255); // filename length limit
  } catch {
    return 'attachment.bin';
  }
}

// Upload to Supabase
async function uploadToSupabase(filename, buffer, contentType, recordId) {
  const storagePath = `crm-files/${recordId}/${Date.now()}-${filename}`;
  const { data, error } = await supabase.storage
    .from(BUCKET_NAME)
    .upload(storagePath, new Uint8Array(buffer), {
      contentType,
      upsert: false,
    });

  if (error) throw new Error(`Upload failed: ${error.message}`);

  const { data: publicUrlData } = supabase.storage
    .from(BUCKET_NAME)
    .getPublicUrl(storagePath);

  return { storagePath, publicUrl: publicUrlData.publicUrl };
}

// Main migration function
async function migrateAttachment(base44, trelloUrl, recordId, recordType) {
  // Check if already migrated
  try {
    const existing = await base44.entities.Attachment.filter({
      original_url: trelloUrl,
      record_id: recordId,
    });
    
    if (existing.length > 0 && existing[0].status === 'completed') {
      return { status: 'skipped', id: existing[0].id, url: existing[0].file_url };
    }
  } catch (e) {
    // No existing attachment, continue
  }

  // Create pending record
  const attachment = await base44.entities.Attachment.create({
    record_id: recordId,
    record_type: recordType,
    file_name: getFilenameFromUrl(trelloUrl),
    original_url: trelloUrl,
    file_url: trelloUrl,
    file_type: 'application/octet-stream',
    status: 'pending',
  });

  try {
    // Download
    await base44.entities.Attachment.update(attachment.id, { status: 'downloading' });
    const { buffer, contentType, size } = await downloadTrelloFile(trelloUrl);
    const filename = getFilenameFromUrl(trelloUrl);

    // Upload to Supabase
    await base44.entities.Attachment.update(attachment.id, { status: 'uploading' });
    const { storagePath, publicUrl } = await uploadToSupabase(filename, buffer, contentType, recordId);

    // Mark as completed
    await base44.entities.Attachment.update(attachment.id, {
      file_url: publicUrl,
      file_type: contentType,
      file_size: size,
      storage_path: storagePath,
      status: 'completed',
      migrated_at: new Date().toISOString(),
    });

    return { status: 'completed', id: attachment.id, url: publicUrl };
  } catch (err) {
    await base44.entities.Attachment.update(attachment.id, {
      status: 'failed',
      error_message: err.message,
    });
    throw err;
  }
}

// Scan and migrate all Trello URLs in a record
async function scanAndMigrateRecord(base44, recordId, recordType, record) {
  const urls = new Map(); // url → migration result
  const fieldsToScan = ['attachments', 'description', 'notes', 'task_type', 'client_name'];

  for (const field of fieldsToScan) {
    const value = record[field];
    if (!value) continue;

    const arrayValue = Array.isArray(value) ? value : [value];
    console.log(`Field "${field}" in ${recordType} ${recordId}:`, arrayValue);
    
    for (const item of arrayValue) {
      const text = typeof item === 'string' ? item : item?.toString?.();
      if (!text) continue;

      const trelloUrls = detectTrelloUrls(text);
      console.log(`Found ${trelloUrls.length} Trello URLs in "${field}":`, trelloUrls);
      
      for (const url of trelloUrls) {
        if (!urls.has(url)) {
          try {
            const result = await migrateAttachment(base44, url, recordId, recordType);
            urls.set(url, result.url);
          } catch (err) {
            console.error(`Failed to migrate ${url}:`, err.message);
            // Continue with next URL instead of crashing
          }
        }
      }
    }
  }

  return urls;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (user.role !== 'admin') return Response.json({ error: 'Admin only' }, { status: 403 });

    const { limit = 100 } = await req.json();

    // Scan all Attachment records with Trello URLs in file_url field
    const attachments = await base44.entities.Attachment.list('', limit);
    let migratedCount = 0;
    let skippedCount = 0;
    let failedCount = 0;

    for (const attachment of attachments) {
      // Skip if already migrated or not a Trello URL
      if (attachment.status === 'completed' || !attachment.file_url) continue;
      
      const isTrelloUrl = /trello\.com|trello-attachments\.s3/.test(attachment.file_url);
      if (!isTrelloUrl) {
        skippedCount++;
        continue;
      }

      try {
        // Download from Trello
        await base44.entities.Attachment.update(attachment.id, { status: 'downloading' });
        const { buffer, contentType, size } = await downloadTrelloFile(attachment.file_url);
        const filename = getFilenameFromUrl(attachment.file_url);

        // Upload to Supabase
        await base44.entities.Attachment.update(attachment.id, { status: 'uploading' });
        const { storagePath, publicUrl } = await uploadToSupabase(filename, buffer, contentType, attachment.record_id);

        // Update attachment with new URL
        await base44.entities.Attachment.update(attachment.id, {
          file_url: publicUrl,
          file_type: contentType,
          file_size: size,
          storage_path: storagePath,
          status: 'completed',
          migrated_at: new Date().toISOString(),
        });

        migratedCount++;
        console.log(`✓ Migrated: ${filename}`);
      } catch (err) {
        failedCount++;
        await base44.entities.Attachment.update(attachment.id, {
          status: 'failed',
          error_message: err.message,
        });
        console.error(`✗ Failed: ${attachment.file_url} - ${err.message}`);
      }
    }

    return Response.json({
      success: true,
      migratedCount,
      skippedCount,
      failedCount,
      totalScanned: attachments.length,
    });
  } catch (error) {
    console.error('Migration function error:', error);
    return Response.json({ 
      error: error.message,
      stack: error.stack
    }, { status: 500 });
  }
});