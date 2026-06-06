import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';
import { createClient as createSupabaseClient } from 'npm:@supabase/supabase-js@2.38.5';

const LOG = '[getCommunicationAttachmentUrl]';
const ATTACHMENT_BUCKET = 'email-attachments';
const SIGNED_URL_TTL_SECONDS = 60 * 60; // 1 hour

/**
 * Returns a fresh Supabase signed URL for a CommunicationAttachment row.
 *
 * Body: { attachment_id: string }
 *
 * Access control: the caller must either be a platform admin, or the
 * parent thread must be in their access scope:
 *   - personal threads → assigned_to matches caller
 *   - team threads     → caller's departments include the thread's
 *                        department_key (or caller is a supervisor)
 *
 * We deliberately mirror the client-side access predicate in
 * src/lib/threadAccess.js rather than relying on row-level security so
 * the same rules govern attachment-bytes access as govern thread-list
 * visibility.
 *
 * Every exit path emits a console log so that a failed click in the UI
 * can be traced to the exact line that returned. The previous version
 * only logged on createSignedUrl failure and inside the outer catch —
 * which meant a request that hit any of the 401/400/404/409/500-no-path
 * branches produced zero log output, indistinguishable from a silent
 * crash. The runtime log "[INFO] Listening on https://127.0.0.1:80/"
 * looking like the only output was actually the function running and
 * exiting cleanly via one of those no-log returns.
 */
Deno.serve(async (req) => {
  // Log the very first thing so we know definitively whether the handler
  // was invoked. If a "500" is reported and this line is missing, the
  // handler isn't running — investigate routing / module load.
  console.log(`${LOG} handler invoked: method=${req.method}`);

  if (req.method !== 'POST') {
    console.warn(`${LOG} rejected non-POST request: ${req.method}`);
    return Response.json({ error: 'POST only' }, { status: 405 });
  }

  // `base44` declared before the try so the catch can reference it for
  // diagnostic detail if needed; null-guarded everywhere downstream.
  let base44 = null;
  let attachmentId = null;

  try {
    base44 = createClientFromRequest(req);
    console.log(`${LOG} SDK client created`);

    const me = await base44.auth.me().catch((err) => {
      console.error(`${LOG} auth.me() threw:`, err?.message, err?.stack);
      return null;
    });
    if (!me) {
      console.warn(`${LOG} unauthorized: no user from auth.me()`);
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }
    console.log(`${LOG} auth user resolved: ${me.email} (id=${me.id}, role=${me.role})`);

    let body = {};
    try {
      body = await req.json();
    } catch (parseErr) {
      console.warn(`${LOG} request body parse failed (treating as empty):`, parseErr?.message);
    }
    attachmentId = body?.attachment_id || null;
    if (!attachmentId) {
      console.warn(`${LOG} missing attachment_id in request body; body keys=${Object.keys(body).join(',')}`);
      return Response.json({ error: 'attachment_id required' }, { status: 400 });
    }
    console.log(`${LOG} looking up attachment: ${attachmentId}`);

    const attachment = await base44.asServiceRole.entities.CommunicationAttachment
      .get(attachmentId)
      .catch((err) => {
        console.error(`${LOG} attachment lookup threw:`, err?.message, err?.stack);
        return null;
      });
    if (!attachment) {
      console.warn(`${LOG} attachment not found: ${attachmentId}`);
      return Response.json({ error: 'Attachment not found' }, { status: 404 });
    }
    console.log(
      `${LOG} attachment found: id=${attachment.id} ` +
        `status=${attachment.download_status} thread=${attachment.thread_id} ` +
        `path=${attachment.storage_path} size=${attachment.size}`,
    );

    if (attachment.download_status !== 'downloaded') {
      console.warn(
        `${LOG} attachment not available: status=${attachment.download_status} ` +
          `error=${attachment.download_error || 'none'}`,
      );
      return Response.json(
        {
          error: 'Attachment is not available',
          download_status: attachment.download_status,
          download_error: attachment.download_error || null,
        },
        { status: 409 },
      );
    }
    if (!attachment.storage_path) {
      console.error(`${LOG} attachment ${attachmentId} has no storage_path — corrupted row`);
      return Response.json(
        { error: 'Attachment has no storage_path (corrupted record)' },
        { status: 500 },
      );
    }

    // Permission check. Admins always pass. Otherwise mirror threadAccess.js.
    // Wrapped in its own try so a throw inside the helper is attributed to
    // the access check and not confused with the signed-URL step that follows.
    const isAdmin = me.role === 'admin';
    if (!isAdmin) {
      console.log(`${LOG} non-admin caller — running access check`);
      const thread = await base44.asServiceRole.entities.CommunicationThread
        .get(attachment.thread_id)
        .catch((err) => {
          console.error(`${LOG} thread lookup threw:`, err?.message, err?.stack);
          return null;
        });
      if (!thread) {
        console.warn(`${LOG} parent thread ${attachment.thread_id} not found`);
        return Response.json({ error: 'Parent thread not found' }, { status: 404 });
      }
      console.log(
        `${LOG} thread loaded: id=${thread.id} inbox_type=${thread.inbox_type} ` +
          `department_key=${thread.department_key} assigned_to=${thread.assigned_to}`,
      );

      let allowed = false;
      try {
        allowed = await callerCanAccessThread(base44, me, thread);
      } catch (predicateErr) {
        // Predicate failure should DENY (fail closed) rather than 500.
        // Without this catch, a synchronous throw inside the helper would
        // bubble to the outer catch and return a generic 500 with no
        // attribution.
        console.error(
          `${LOG} access predicate threw — failing closed:`,
          predicateErr?.message,
          predicateErr?.stack,
        );
        allowed = false;
      }
      if (!allowed) {
        console.warn(
          `${LOG} access denied for user ${me.id} (${me.email}) on attachment ${attachmentId} (thread ${thread.id})`,
        );
        return Response.json({ error: 'Forbidden' }, { status: 403 });
      }
      console.log(`${LOG} access check passed for user ${me.email}`);
    } else {
      console.log(`${LOG} access check bypassed: caller is platform admin`);
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseKey = Deno.env.get('SUPABASE_KEY');
    if (!supabaseUrl || !supabaseKey) {
      console.error(
        `${LOG} Supabase env not configured — SUPABASE_URL_set=${!!supabaseUrl} ` +
          `SUPABASE_KEY_set=${!!supabaseKey}`,
      );
      return Response.json(
        { error: 'Supabase not configured' },
        { status: 500 },
      );
    }

    console.log(`${LOG} generating signed URL for path ${attachment.storage_path}`);
    const supabase = createSupabaseClient(supabaseUrl, supabaseKey);
    const { data: signed, error: signError } = await supabase.storage
      .from(ATTACHMENT_BUCKET)
      .createSignedUrl(attachment.storage_path, SIGNED_URL_TTL_SECONDS);
    if (signError || !signed?.signedUrl) {
      console.error(
        `${LOG} createSignedUrl failed: bucket=${ATTACHMENT_BUCKET} ` +
          `path=${attachment.storage_path} error=${signError?.message || 'empty_response'}`,
      );
      return Response.json(
        { error: 'Failed to generate signed URL', detail: signError?.message || null },
        { status: 500 },
      );
    }
    console.log(
      `${LOG} signed URL generated successfully for ${attachment.filename}, ` +
        `expires_in=${SIGNED_URL_TTL_SECONDS}s`,
    );

    return Response.json({
      attachment_id: attachmentId,
      filename: attachment.filename,
      content_type: attachment.content_type,
      size: attachment.size,
      signed_url: signed.signedUrl,
      expires_in: SIGNED_URL_TTL_SECONDS,
    });
  } catch (e) {
    // Final safety net — any uncaught throw lands here. Logs include the
    // attachment_id we were processing (if known) and a full stack so the
    // failure can be attributed even when it bubbles from deep inside
    // the SDK or createSignedUrl.
    console.error(
      `${LOG} fatal error processing attachment_id=${attachmentId}:`,
      e?.message || e,
    );
    if (e?.stack) console.error(`${LOG} stack:`, e.stack);
    return Response.json(
      {
        error: 'Internal error',
        message: e?.message || String(e),
        attachment_id: attachmentId,
      },
      { status: 500 },
    );
  }
});

async function callerCanAccessThread(base44, me, thread) {
  // Personal threads: only the assigned user (matching by id OR email).
  if (thread.inbox_type === 'personal') {
    return thread.assigned_to === me.id || thread.assigned_to === me.email;
  }

  // Internal chat: only listed participants in thread.notes.
  const isInternal =
    thread.source_channel === 'internal' ||
    thread.inbox_type === 'internal' ||
    thread.department_key === 'internal';
  if (isInternal) {
    if (thread.assigned_to === me.id || thread.assigned_to === me.email) return true;
    try {
      const parsed = JSON.parse(thread.notes || '{}');
      const ids = Array.isArray(parsed.participant_ids) ? parsed.participant_ids : [];
      return ids.includes(me.id) || (me.email && ids.includes(me.email));
    } catch {
      return false;
    }
  }

  // Team threads: caller's departments must include the thread's department_key.
  // Supervisors (platform admin or canonical supervisor functional roles)
  // see everything — we re-check using FunctionalAssignment.
  const userRecord = await base44.asServiceRole.entities.User
    .get(me.id)
    .catch((err) => {
      console.warn(`${LOG} User.get(${me.id}) failed during access check:`, err?.message);
      return null;
    });
  const userDepartments = Array.isArray(userRecord?.departments) && userRecord.departments.length > 0
    ? userRecord.departments
    : userRecord?.department
      ? [userRecord.department]
      : [];

  const fnAssign = await base44.asServiceRole.entities.FunctionalAssignment
    .filter({ user_email: me.email })
    .catch((err) => {
      console.warn(`${LOG} FunctionalAssignment lookup failed during access check:`, err?.message);
      return [];
    });
  const functionalRole = fnAssign?.[0]?.assigned_role || null;
  const SUPERVISOR_ROLES = new Set([
    'executive_director', 'app_manager', 'executive', 'director',
  ]);
  if (SUPERVISOR_ROLES.has(functionalRole)) return true;

  return userDepartments.includes(thread.department_key);
}
