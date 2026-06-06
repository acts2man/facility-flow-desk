import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

/**
 * After Attachment records are migrated (Trello → Supabase),
 * this function updates all entity fields that contain the old URLs
 * with the new Supabase URLs.
 *
 * Runs after migrateTrelloFiles completes and marks files as "completed".
 */

async function replaceUrlsInField(value, urlMap) {
  if (!value) return value;
  if (typeof value === 'string') {
    let result = value;
    for (const [oldUrl, newUrl] of Object.entries(urlMap)) {
      result = result.replaceAll(oldUrl, newUrl);
    }
    return result;
  }
  if (Array.isArray(value)) {
    return value.map(item => {
      if (typeof item === 'string') {
        let result = item;
        for (const [oldUrl, newUrl] of Object.entries(urlMap)) {
          result = result.replaceAll(oldUrl, newUrl);
        }
        return result;
      }
      return item;
    });
  }
  return value;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (user.role !== 'admin') return Response.json({ error: 'Admin only' }, { status: 403 });

    const { recordType, recordId } = await req.json();

    if (!recordType || !recordId) {
      return Response.json({ error: 'recordType and recordId required' }, { status: 400 });
    }

    // Get all completed attachments for this record
    const attachments = await base44.entities.Attachment.filter({
      record_type: recordType,
      record_id: recordId,
      status: 'completed',
    });

    if (attachments.length === 0) {
      return Response.json({ success: true, updatedFields: 0, message: 'No completed attachments found' });
    }

    // Build URL map: old → new
    const urlMap = {};
    attachments.forEach(a => {
      if (a.original_url && a.file_url) {
        urlMap[a.original_url] = a.file_url;
      }
    });

    // Get the record
    const record = await base44.entities[recordType].filter({ id: recordId }).then(r => r[0]);
    if (!record) {
      return Response.json({ error: 'Record not found' }, { status: 404 });
    }

    // Fields to scan and replace
    const fieldsToUpdate = ['attachments', 'description', 'notes', 'task_type', 'client_name'];
    const updates = {};
    let updatedFieldCount = 0;

    for (const field of fieldsToUpdate) {
      if (field in record) {
        const newValue = await replaceUrlsInField(record[field], urlMap);
        if (newValue !== record[field]) {
          updates[field] = newValue;
          updatedFieldCount++;
        }
      }
    }

    // Apply updates
    if (updatedFieldCount > 0) {
      await base44.entities[recordType].update(recordId, updates);
    }

    return Response.json({
      success: true,
      recordType,
      recordId,
      attachmentsProcessed: attachments.length,
      urlsReplaced: Object.keys(urlMap).length,
      fieldsUpdated: updatedFieldCount,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});