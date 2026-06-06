import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';
import { createClient as createSupabaseClient } from 'npm:@supabase/supabase-js@2.38.5';

const LOG = '[processInboundEmail]';

// ─── THREADING LOGIC (inlined) ─────────────────────────────────────────────
function normalizeSubject(subject) {
  if (!subject) return '';
  return subject
    .replace(/^(re|fwd|fw):\s*/gi, '')
    .trim()
    .toLowerCase();
}

function getEmailLocal(email) {
  if (!email) return null;
  return email.split('@')[0].toLowerCase();
}

// ─── DEPARTMENT & USER ROUTING ─────────────────────────────────────────────
// Map: inbound local-part → internal department key.
// `placement` department accepts BOTH `senioradvisors@` (the new external
// identity) and `placement@` (legacy address — kept so existing inbound
// references and reply chains keep working).
const DEPARTMENT_INBOXES = {
  placement: 'placement',
  senioradvisors: 'placement',
  accounting: 'accounting',
  residentservices: 'resident_services',
  billing: 'billing',
  admin: 'admin',
};

const INBOX_DOMAIN = 'inbox.sacseniorcarecrm.com';

async function determineRouting(base44, toEmail) {
  if (!toEmail) {
    console.warn(`${LOG} determineRouting called with empty toEmail — defaulting to general`);
    return { department: 'general', assignedToUserId: null, inboxType: 'team', userDepartment: null };
  }

  const toEmailLower = toEmail.toLowerCase().trim();
  const localPart = getEmailLocal(toEmail);
  const domain = toEmail.split('@')[1]?.toLowerCase().trim();

  console.log(`${LOG} determineRouting: toEmail=${toEmail} domain=${domain} localPart=${localPart}`);

  // Only route emails sent to our inbox domain
  if (domain === INBOX_DOMAIN) {
    // First check: is it a known DEPARTMENT address?
    if (DEPARTMENT_INBOXES[localPart]) {
      const dept = DEPARTMENT_INBOXES[localPart];
      console.log(`${LOG} routing as: team — Matched department inbox: ${localPart} → dept=${dept}`);
      return { department: dept, assignedToUserId: null, inboxType: 'team', userDepartment: null };
    }

    // Second check: is it a PERSONAL inbox address matching a user's inbox_email?
    // CRITICAL: a personal-inbox match must NOT inherit the user's department
    // membership — the thread is purely personal and should carry no
    // department badge in the UI (Bug 2). The user's department is only
    // returned in `userDepartment` for callers that need it for analytics;
    // the `department` field used by thread routing is the sentinel
    // string 'personal' so the create call satisfies the schema's required
    // string constraint (the entity rejected null with a 422). All UI
    // gates on `inbox_type === 'personal'`, never on `department_key`, so
    // this sentinel is invisible to the user.
    //
    // Use User.list with an explicit limit (matching listInternalChatUsers)
    // because Base44 SDK's default page size on `.filter({})` was small
    // enough to silently exclude users with later-created accounts (e.g.
    // dmorales — see fix/personal-inbox-not-receiving).
    try {
      const users = await base44.asServiceRole.entities.User.list('-created_date', 500);
      console.log(`${LOG} user lookup: fetched ${users?.length ?? 0} users for inbox_email match against "${toEmailLower}"`);
      const matchedUser = (users || []).find(
        (u) => u.inbox_email && u.inbox_email.toLowerCase().trim() === toEmailLower,
      );
      if (matchedUser) {
        const userDept = matchedUser.department || null;
        console.log(`${LOG} routing as: personal — matched user ${matchedUser.first_name} ${matchedUser.last_name} (${matchedUser.id}), userDept=${userDept} (thread department_key='personal' sentinel)`);
        return { department: 'personal', assignedToUserId: matchedUser.id, inboxType: 'personal', userDepartment: userDept };
      }

      // No match — log every registered inbox_email so we can see exactly
      // why we missed. This was previously a silent fallthrough that produced
      // orphaned threads with department='general' and no assigned_to, which
      // never surfaced in any user's My Inbox.
      const registered = (users || [])
        .map((u) => u.inbox_email)
        .filter(Boolean)
        .map((e) => e.toLowerCase().trim());
      console.warn(
        `${LOG} routing as: unknown — no user has inbox_email="${toEmailLower}" ` +
          `among ${registered.length} registered inbox addresses: [${registered.join(', ')}]. ` +
          `Email will fall back to general inbox and not appear in any My Inbox.`,
      );
    } catch (err) {
      console.error(`${LOG} Error querying users for inbox_email routing:`, err.message);
    }
  } else {
    console.log(`${LOG} routing as: team — domain "${domain}" is not the inbox domain (${INBOX_DOMAIN})`);
  }

  // Final fallback — treat as team/general
  return { department: 'general', assignedToUserId: null, inboxType: 'team', userDepartment: null };
}

async function findThreadByMessageId(base44, messageId) {
  if (!messageId) return null;
  try {
    const messages = await base44.asServiceRole.entities.CommunicationMessage.filter({
      message_id: messageId,
    });
    if (!messages || messages.length === 0) {
      console.log(`${LOG} no CommunicationMessage matches message_id=${messageId}`);
      return null;
    }
    // Defensive: a soft-deleted or otherwise-unusable message row could
    // still come back from the filter. Require both a thread_id pointer
    // AND a non-null id on the message itself before trusting it.
    const candidate = messages[0];
    if (!candidate?.id || !candidate?.thread_id) {
      console.warn(
        `${LOG} matched message ${candidate?.id} for message_id=${messageId} ` +
          `is missing thread_id (id=${candidate?.id}, thread_id=${candidate?.thread_id}) — treating as no match`,
      );
      return null;
    }

    const threadId = candidate.thread_id;
    console.log(`${LOG} In-Reply-To match: message=${candidate.id}, thread=${threadId} — verifying thread still exists`);

    // Verify the thread is fetchable in its own right. The previous version
    // used `.filter({id})`, which can still return a soft-deleted row in
    // some Base44 configurations. Using `.get` and falling back to filter
    // (in case the SDK version differs) gives us two read paths to confirm.
    let thread = null;
    try {
      thread = await base44.asServiceRole.entities.CommunicationThread.get(threadId);
    } catch (getErr) {
      console.warn(
        `${LOG} CommunicationThread.get(${threadId}) failed: ${getErr?.message} — ` +
          `falling back to filter`,
      );
    }
    if (!thread) {
      const threads = await base44.asServiceRole.entities.CommunicationThread.filter({ id: threadId });
      thread = threads?.[0] || null;
    }

    if (!thread || !thread.id) {
      console.warn(
        `${LOG} WARNING: thread ${threadId} referenced by message ${candidate.id} ` +
          `is missing or deleted — falling back to fresh thread`,
      );
      return null;
    }

    // Also reject threads in any explicit deleted/archived state. Some
    // Base44 entities expose a soft-delete flag — guard against the common
    // names so a hidden thread doesn't re-host an inbound reply.
    if (thread.deleted_at || thread.is_deleted === true || thread.archived === true) {
      console.warn(
        `${LOG} WARNING: thread ${threadId} is soft-deleted ` +
          `(deleted_at=${thread.deleted_at} is_deleted=${thread.is_deleted} archived=${thread.archived}) — ` +
          `falling back to fresh thread`,
      );
      return null;
    }

    console.log(`${LOG} thread ${threadId} confirmed, threading message into it`);
    return thread;
  } catch (err) {
    console.error(`${LOG} Error searching by message_id ${messageId}:`, err?.message, err?.stack);
  }
  return null;
}

async function findThreadBySubjectAndSender(base44, departmentKey, fromEmail, subject) {
  if (!departmentKey || !fromEmail || !subject) return null;
  try {
    const normalizedSubject = normalizeSubject(subject);
    const threads = await base44.asServiceRole.entities.CommunicationThread.filter({
      department_key: departmentKey,
      normalized_subject: normalizedSubject,
    });
    if (threads.length > 0) {
      for (const thread of threads) {
        const messages = await base44.asServiceRole.entities.CommunicationMessage.filter({
          thread_id: thread.id,
          from_email: fromEmail,
        });
        if (messages.length > 0) {
          return thread;
        }
      }
    }
  } catch (err) {
    console.error(`${LOG} Error searching by subject/sender:`, err.message);
  }
  return null;
}

// ─── FETCH EMAIL CONTENT FROM RESEND API ────────────────────────────────────
// Resend webhooks only include metadata — body must be fetched separately
async function fetchEmailContent(emailId, resendApiKey) {
  if (!emailId || !resendApiKey) return { text: '', html: '' };
  try {
    const res = await fetch(`https://api.resend.com/emails/receiving/${emailId}`, {
      headers: {
        'Authorization': `Bearer ${resendApiKey}`,
        'Content-Type': 'application/json',
      },
    });
    if (!res.ok) {
      console.error(`${LOG} Resend API fetch failed: ${res.status} ${res.statusText}`);
      return { text: '', html: '' };
    }
    const data = await res.json();
    console.log(`${LOG} Fetched email content from Resend API, keys: ${Object.keys(data).join(', ')}`);
    console.log(`${LOG} Resend API from field: ${JSON.stringify(data.from)}`);
    return {
      text: data.text || data.body_text || '',
      html: data.html || data.body_html || '',
      headers: data.headers || {},
      from: data.from || null,
      attachments: Array.isArray(data.attachments) ? data.attachments : [],
    };
  } catch (err) {
    console.error(`${LOG} Error fetching email content:`, err.message);
    return { text: '', html: '' };
  }
}

// ─── BODY SANITIZATION ─────────────────────────────────────────────────────
// Base44 entity fields have a maximum stored size. The exact threshold isn't
// documented; we've observed `CommunicationMessage.body_html` rejecting
// large Outlook replies with:
//   "Field 'body_html' exceeds the maximum allowed size."
// Outlook replies are typically large because they (a) inline images as
// base64 data: URIs and (b) carry the full quoted history of every prior
// message in the thread. Both are mostly redundant — the inline images
// are usually also attached as separate files (which we already persist
// to Supabase), and the quoted history is by definition already on
// earlier CommunicationMessage rows in the thread.
//
// `sanitizeBodyHtml` applies three passes when the body exceeds the soft
// limit, each cheaper than the next:
//   1. Strip base64 inline images (typically 80% of the bloat)
//   2. Trim quoted history at common email-client markers
//   3. Hard-truncate to the soft limit and append a marker
//
// All three are no-ops when the body is already under the limit, so
// normal-size emails are passed through unchanged.
const BODY_HTML_SOFT_LIMIT = 500 * 1024; // 500KB target after sanitization
const BODY_TEXT_SOFT_LIMIT = 200 * 1024; // 200KB; text bodies should rarely be near this

function stripInlineBase64Images(html) {
  if (!html) return { html: '', stripped: 0 };
  // Matches <img ... src="data:image/...;base64,...." ...> with either
  // quote style and tolerates extra attrs in any position.
  const re = /<img\b[^>]*\bsrc\s*=\s*(?:"data:image\/[^"]+"|'data:image\/[^']+')[^>]*>/gi;
  let stripped = 0;
  const out = html.replace(re, () => {
    stripped++;
    return '<span class="stripped-inline-image" style="color:#888;font-style:italic">[inline image — see attachments]</span>';
  });
  return { html: out, stripped };
}

function trimQuotedHistory(html) {
  if (!html) return { html: '', trimmed: false };
  // Markers ordered by specificity — first match wins. Each one indicates
  // the start of quoted prior-message content that we can safely drop
  // because (a) it's a duplicate of an earlier message in the thread and
  // (b) the user wrote their fresh reply ABOVE this marker.
  const markers = [
    /<div\b[^>]*class\s*=\s*["']?gmail_quote["']?[^>]*>/i,
    /<blockquote\b[^>]*type\s*=\s*["']cite["'][^>]*>/i,
    /<div\b[^>]*id\s*=\s*["']?(appendonsend|OutlookMessageHeader|divRplyFwdMsg)["']?[^>]*>/i,
    /<div\b[^>]*class\s*=\s*["']?WordSection1["']?[^>]*>/i,
    /-----\s*Original Message\s*-----/i,
    /On\s+[^<\n]{1,200}wrote:/i,
    /From:\s*[^<\n]{1,200}\bSent:\s*[^<\n]{1,200}\bTo:/is,
  ];
  for (const re of markers) {
    const idx = html.search(re);
    if (idx > 0) {
      return {
        html: html.slice(0, idx).trim() +
          '\n<p class="trimmed-history" style="color:#888;font-style:italic">[Earlier conversation in this thread trimmed for storage]</p>',
        trimmed: true,
      };
    }
  }
  return { html, trimmed: false };
}

function hardTruncate(html, limit) {
  if (!html || html.length <= limit) return { html, truncated: false };
  return {
    html: html.slice(0, limit) +
      '\n<p style="color:#888;font-style:italic">[Content truncated — exceeds size limit]</p>',
    truncated: true,
  };
}

function sanitizeBodyHtml(html) {
  if (!html) return { html: '', stripped: 0, trimmed: false, truncated: false, originalSize: 0 };
  const originalSize = html.length;
  if (originalSize <= BODY_HTML_SOFT_LIMIT) {
    return { html, stripped: 0, trimmed: false, truncated: false, originalSize };
  }
  console.log(`${LOG} body_html exceeds threshold (${originalSize} > ${BODY_HTML_SOFT_LIMIT}), processing...`);

  let result = html;

  // Pass 1: strip inline images. Cheapest and most-effective for Outlook.
  const r1 = stripInlineBase64Images(result);
  result = r1.html;
  if (r1.stripped > 0) {
    console.log(`${LOG} stripped ${r1.stripped} inline images, size now ${result.length}`);
  }

  // Pass 2: trim quoted history.
  let trimmed = false;
  if (result.length > BODY_HTML_SOFT_LIMIT) {
    const r2 = trimQuotedHistory(result);
    result = r2.html;
    trimmed = r2.trimmed;
    console.log(`${LOG} trimmed quoted history=${trimmed}, size now ${result.length}`);
  }

  // Pass 3: hard truncate as a last resort.
  let truncated = false;
  if (result.length > BODY_HTML_SOFT_LIMIT) {
    console.log(`${LOG} body still too large after processing, hard truncating`);
    const r3 = hardTruncate(result, BODY_HTML_SOFT_LIMIT);
    result = r3.html;
    truncated = r3.truncated;
  }

  return { html: result, stripped: r1.stripped, trimmed, truncated, originalSize };
}

function truncateBodyText(text) {
  if (!text || text.length <= BODY_TEXT_SOFT_LIMIT) return text;
  console.log(`${LOG} body_text exceeds threshold (${text.length} > ${BODY_TEXT_SOFT_LIMIT}), truncating`);
  return text.slice(0, BODY_TEXT_SOFT_LIMIT) +
    '\n\n[Content truncated — exceeds size limit]';
}

// ─── ATTACHMENT PROCESSING ─────────────────────────────────────────────────
// Limits and the type allowlist are intentionally conservative — anything
// rejected here just gets persisted as a `skipped` CommunicationAttachment
// row with a download_error, never breaks the rest of the email flow.
const ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024; // 25 MB
const ATTACHMENT_MAX_PER_MESSAGE = 10;
const ATTACHMENT_BUCKET = 'email-attachments';
const ATTACHMENT_SIGNED_URL_TTL_SECONDS = 60 * 60; // 1 hour
const ATTACHMENT_ALLOWED_MIME_PREFIXES = ['image/', 'text/'];
const ATTACHMENT_ALLOWED_MIME_EXACT = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/csv',
  'text/plain',
  'application/json',
  'application/zip',
]);

function isAllowedMimeType(contentType) {
  if (!contentType) return false;
  const ct = String(contentType).toLowerCase().split(';')[0].trim();
  if (ATTACHMENT_ALLOWED_MIME_EXACT.has(ct)) return true;
  return ATTACHMENT_ALLOWED_MIME_PREFIXES.some((p) => ct.startsWith(p));
}

// Strip directory components and any chars that aren't safe in a Supabase
// storage path. Falls back to "attachment" so we never produce an empty
// filename that breaks the path.
function sanitizeFilename(name) {
  if (!name) return 'attachment';
  const base = String(name).split(/[\\/]/).pop() || 'attachment';
  return base.replace(/[^a-zA-Z0-9._\-]/g, '_').slice(0, 200) || 'attachment';
}

function decodeBase64ToBytes(b64) {
  // atob is available in Deno; this is the same pattern uploadPhotoToSupabase
  // uses, so we match it for consistency.
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// Process all attachments on a single inbound email. Per-attachment
// failures are logged + persisted as 'skipped'/'failed' rows but never
// throw, so the message and thread remain healthy.
async function processAttachments(base44, {
  attachments,
  threadId,
  messageId,
  residentId,
  emailId,
  resendApiKey,
}) {
  if (!Array.isArray(attachments) || attachments.length === 0) {
    console.log(`${LOG} no attachments to process`);
    return { processed: 0, skipped: 0, failed: 0 };
  }

  console.log(`${LOG} received ${attachments.length} attachments, processing...`);
  // One-time diagnostic so we can see the actual shape of the attachment
  // metadata Resend sends. The original code assumed `data.attachments[].content`
  // (inline base64) or `data.attachments[].url` — in practice Resend's
  // /emails/receiving/{id} response contains metadata only and requires a
  // separate authenticated GET to retrieve the bytes. Logging the keys here
  // tells us exactly which field the bytes-or-pointer lives under for this
  // org's account, so the retrieval logic can adapt without another deploy.
  try {
    console.log(
      `${LOG} attachment metadata sample keys: ` +
        attachments
          .slice(0, 3)
          .map((a, i) => `[${i}] {${Object.keys(a || {}).join(',')}}`)
          .join(' '),
    );
  } catch { /* diagnostic only */ }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const supabaseKey = Deno.env.get('SUPABASE_KEY');
  if (!supabaseUrl || !supabaseKey) {
    console.error(`${LOG} SUPABASE_URL/SUPABASE_KEY not configured — persisting attachment metadata only, no bytes will be uploaded`);
  }
  const supabase = supabaseUrl && supabaseKey
    ? createSupabaseClient(supabaseUrl, supabaseKey)
    : null;

  const truncated = attachments.slice(0, ATTACHMENT_MAX_PER_MESSAGE);
  if (truncated.length < attachments.length) {
    console.warn(
      `${LOG} attachment count ${attachments.length} exceeds per-message cap ${ATTACHMENT_MAX_PER_MESSAGE} — ignoring the extras`,
    );
  }

  let processed = 0;
  let skipped = 0;
  let failed = 0;

  for (const att of truncated) {
    // Resend's webhook payload shape varies; tolerate snake_case / camelCase
    // and accept either inline base64 (`content`) or a hosted URL.
    const filename = sanitizeFilename(att?.filename || att?.name || 'attachment');
    const contentType =
      att?.content_type || att?.contentType || att?.mime_type || att?.mimeType || 'application/octet-stream';
    const declaredSize = Number(att?.size || att?.size_bytes || 0) || 0;
    const resendAttachmentId = att?.id || att?.attachment_id || null;
    const inlineBase64 = att?.content || att?.content_base64 || att?.data || null;
    // Permissive URL detection — Resend has used `url`, `download_url`, and
    // `attachment_url` across SDK versions, and some shapes nest under `href`.
    const remoteUrl =
      att?.url || att?.download_url || att?.attachment_url || att?.href || att?.path || null;

    const baseRow = {
      thread_id: threadId,
      message_id: messageId,
      filename,
      content_type: contentType,
      size: declaredSize,
      resend_attachment_id: resendAttachmentId,
      direction: 'inbound',
      resident_id: residentId || undefined,
    };

    // Validate before pulling bytes — saves bandwidth on rejected items.
    if (!isAllowedMimeType(contentType)) {
      console.warn(`${LOG} skipped attachment ${filename}: disallowed_mime_type=${contentType}`);
      await safeCreateAttachment(base44, {
        ...baseRow,
        download_status: 'skipped',
        download_error: `disallowed_mime_type:${contentType}`,
      });
      skipped++;
      continue;
    }
    if (declaredSize > ATTACHMENT_MAX_BYTES) {
      console.warn(`${LOG} skipped attachment ${filename}: size_exceeds_limit (${declaredSize} > ${ATTACHMENT_MAX_BYTES})`);
      await safeCreateAttachment(base44, {
        ...baseRow,
        download_status: 'skipped',
        download_error: `size_exceeds_limit:${declaredSize}`,
      });
      skipped++;
      continue;
    }

    // Acquire bytes. Three paths, tried in order:
    //   1. inline base64 in the metadata (`att.content`) — present only for
    //      tiny attachments on some Resend account configurations
    //   2. URL field in the metadata — when present, requires Authorization
    //      if it points at api.resend.com (the metadata is privileged data)
    //   3. authenticated GET to the per-attachment Resend endpoint,
    //      `/emails/receiving/{emailId}/attachments/{attachmentId}` — the
    //      canonical pattern for fetching attachment bytes when the bytes
    //      aren't inline. This is the path that fixes the
    //      "no_content_or_url" mass-failure reported in the field.
    //
    // Each path's failure mode is recorded as a distinct download_error so
    // logs say exactly which step broke instead of the previous generic
    // "no_content_or_url".
    let bytes = null;
    let retrievalMethod = null;
    try {
      if (inlineBase64) {
        console.log(`${LOG} retrieving ${filename} via inline base64 (${inlineBase64.length} chars)`);
        bytes = decodeBase64ToBytes(inlineBase64);
        retrievalMethod = 'inline';
      } else if (remoteUrl) {
        console.log(`${LOG} retrieving ${filename} via URL ${remoteUrl}`);
        const headers = {};
        // The URL is privileged data and may require the same Authorization
        // header the body-fetch call uses if it points at Resend.
        if (resendApiKey && /(^|\.)resend\.com/i.test(remoteUrl)) {
          headers.Authorization = `Bearer ${resendApiKey}`;
        }
        const resp = await fetch(remoteUrl, { headers });
        if (!resp.ok) throw new Error(`url_fetch_${resp.status}`);
        const ab = await resp.arrayBuffer();
        bytes = new Uint8Array(ab);
        retrievalMethod = 'url';
      } else if (resendAttachmentId && emailId && resendApiKey) {
        // Per-attachment authenticated GET. Documented pattern for inbound
        // email APIs is /{email_id}/attachments/{attachment_id} — we try
        // that and fall back to the same path without "receiving/" in case
        // Resend renames the route between versions.
        const candidates = [
          `https://api.resend.com/emails/receiving/${emailId}/attachments/${resendAttachmentId}`,
          `https://api.resend.com/emails/${emailId}/attachments/${resendAttachmentId}`,
        ];
        let lastErr = null;
        for (const url of candidates) {
          console.log(`${LOG} retrieving ${filename} via Resend API ${url}`);
          try {
            const resp = await fetch(url, {
              headers: {
                Authorization: `Bearer ${resendApiKey}`,
                Accept: 'application/json, application/octet-stream',
              },
            });
            if (!resp.ok) {
              lastErr = `api_${resp.status}`;
              continue;
            }
            // The response may be raw bytes (octet-stream) OR JSON with a
            // `content` (base64) / `download_url` field. Handle both.
            const ctype = (resp.headers.get('content-type') || '').toLowerCase();
            if (ctype.startsWith('application/json')) {
              const j = await resp.json();
              const innerB64 = j?.content || j?.content_base64 || j?.data || null;
              const innerUrl = j?.url || j?.download_url || null;
              if (innerB64) {
                bytes = decodeBase64ToBytes(innerB64);
              } else if (innerUrl) {
                const r2 = await fetch(innerUrl, {
                  headers: /(^|\.)resend\.com/i.test(innerUrl)
                    ? { Authorization: `Bearer ${resendApiKey}` }
                    : undefined,
                });
                if (!r2.ok) {
                  lastErr = `inner_url_${r2.status}`;
                  continue;
                }
                bytes = new Uint8Array(await r2.arrayBuffer());
              } else {
                lastErr = 'api_json_no_content_or_url';
                continue;
              }
            } else {
              bytes = new Uint8Array(await resp.arrayBuffer());
            }
            retrievalMethod = 'resend_api';
            break;
          } catch (e) {
            lastErr = e.message || 'api_throw';
          }
        }
        if (!bytes) throw new Error(lastErr || 'resend_api_all_failed');
      } else {
        // No bytes source AND no way to fetch them. Record exactly which
        // input was missing so logs surface the cause unambiguously.
        const missing = [
          !resendAttachmentId && 'attachment_id',
          !emailId && 'email_id',
          !resendApiKey && 'RESEND_API_KEY',
        ].filter(Boolean).join(',');
        throw new Error(`no_content_or_url_and_cannot_fetch:missing=${missing || 'all_pointers'}`);
      }
    } catch (err) {
      console.error(`${LOG} failed to retrieve attachment ${filename}: ${err.message}`);
      await safeCreateAttachment(base44, {
        ...baseRow,
        download_status: 'failed',
        download_error: `retrieve_error:${err.message}`,
      });
      failed++;
      continue;
    }
    console.log(`${LOG} retrieved ${filename} via ${retrievalMethod} (${bytes.byteLength} bytes)`);

    // Re-check size against actual bytes (the declared size may have been 0
    // for inline payloads). Reject if larger than the cap.
    const actualSize = bytes.byteLength;
    if (actualSize > ATTACHMENT_MAX_BYTES) {
      console.warn(`${LOG} skipped attachment ${filename}: actual_size_exceeds_limit (${actualSize})`);
      await safeCreateAttachment(base44, {
        ...baseRow,
        size: actualSize,
        download_status: 'skipped',
        download_error: `actual_size_exceeds_limit:${actualSize}`,
      });
      skipped++;
      continue;
    }
    if (actualSize === 0) {
      // Persist as skipped — zero-byte attachments are almost always corrupt
      // and we don't want a "download" link pointing at an empty file.
      console.warn(`${LOG} skipped attachment ${filename}: zero_byte`);
      await safeCreateAttachment(base44, {
        ...baseRow,
        size: 0,
        download_status: 'skipped',
        download_error: 'zero_byte',
      });
      skipped++;
      continue;
    }

    // Upload to Supabase. If Supabase isn't configured we still persist the
    // metadata so the UI can show a broken-attachment indicator.
    const storagePath = `${threadId}/${messageId}/${filename}`;
    let signedUrl = null;
    if (supabase) {
      const { error: uploadError } = await supabase.storage
        .from(ATTACHMENT_BUCKET)
        .upload(storagePath, bytes, { contentType, upsert: true });
      if (uploadError) {
        console.error(`${LOG} supabase upload failed for ${filename}: ${uploadError.message}`);
        await safeCreateAttachment(base44, {
          ...baseRow,
          size: actualSize,
          storage_path: storagePath,
          download_status: 'failed',
          download_error: `supabase_upload_error:${uploadError.message}`,
        });
        failed++;
        continue;
      }
      console.log(`${LOG} attachment uploaded to ${ATTACHMENT_BUCKET}/${storagePath} (${actualSize} bytes)`);

      // Generate an initial signed URL so the row has something to show
      // immediately. UI code re-signs via getCommunicationAttachmentUrl.
      const { data: signed, error: signError } = await supabase.storage
        .from(ATTACHMENT_BUCKET)
        .createSignedUrl(storagePath, ATTACHMENT_SIGNED_URL_TTL_SECONDS);
      if (signError) {
        console.warn(`${LOG} createSignedUrl failed for ${filename}: ${signError.message}`);
      } else {
        signedUrl = signed?.signedUrl || null;
      }
    }

    // Defense in depth — only claim 'downloaded' status if BOTH the
    // Supabase client was configured AND the inputs needed to retrieve
    // bytes later are non-empty strings. `safeCreateAttachment` does a
    // post-create read-back and will demote any row whose required fields
    // didn't actually persist (schema drift), but checking here too means
    // a row never goes out as 'downloaded' if we already know it's bad.
    const canClaimDownloaded =
      !!supabase &&
      typeof storagePath === 'string' && storagePath.length > 0 &&
      typeof threadId === 'string' && threadId.length > 0 &&
      typeof messageId === 'string' && messageId.length > 0;

    const finalStatus = canClaimDownloaded ? 'downloaded' : 'failed';
    let finalError;
    if (!supabase) finalError = 'supabase_not_configured';
    else if (!threadId) finalError = 'missing_thread_id_in_processAttachments';
    else if (!messageId) finalError = 'missing_message_id_in_processAttachments';
    else if (!storagePath) finalError = 'missing_storage_path';
    // canClaimDownloaded === true → finalError stays undefined

    await safeCreateAttachment(base44, {
      ...baseRow,
      size: actualSize,
      storage_path: storagePath,
      storage_url: signedUrl || undefined,
      download_status: finalStatus,
      download_error: finalError,
    });
    if (finalStatus === 'downloaded') {
      processed++;
    } else {
      failed++;
    }
  }

  console.log(
    `${LOG} attachment processing complete: processed=${processed} skipped=${skipped} failed=${failed}` +
      (residentId ? ` (resident_id=${residentId} auto-linked on each row)` : ''),
  );
  return { processed, skipped, failed };
}

// Critical fields a 'downloaded' row MUST have for getCommunicationAttachmentUrl
// to be able to retrieve the bytes later. If any are missing after create,
// the row is unusable and we demote it to 'failed' so the UI doesn't show
// a broken download link.
const ATTACHMENT_REQUIRED_DOWNLOADED_FIELDS = ['thread_id', 'message_id', 'storage_path'];

async function safeCreateAttachment(base44, row) {
  // Diagnostic: log the EXACT payload we're about to send. If Base44's
  // CommunicationAttachment schema is missing fields (the additions from
  // PR #42 — thread_id, storage_path, direction, resident_id,
  // download_error — must be published in the Base44 entity dashboard
  // before they're recognized), comparing this payload to the post-create
  // read-back below will show definitively which fields got silently
  // dropped.
  const cleaned = Object.fromEntries(
    Object.entries(row).filter(([, v]) => v !== undefined),
  );
  console.log(
    `${LOG} creating CommunicationAttachment row with: ` +
      `thread_id=${cleaned.thread_id} message_id=${cleaned.message_id} ` +
      `storage_path=${cleaned.storage_path} status=${cleaned.download_status} ` +
      `filename=${cleaned.filename}`,
  );

  let created = null;
  try {
    created = await base44.asServiceRole.entities.CommunicationAttachment.create(cleaned);
    console.log(`${LOG} row created: id=${created?.id}`);
  } catch (err) {
    console.error(`${LOG} failed to persist CommunicationAttachment row (${row.filename}):`, err.message);
    return null;
  }

  // Defensive read-back: schema drift in Base44 silently drops unknown
  // fields. A row sent with status='downloaded' + storage_path='X' can
  // come back as status='downloaded' + storage_path=null if the schema
  // doesn't include storage_path. That row would show as available in
  // the UI but every download attempt would 500 (no storage_path).
  //
  // We only run this verification when status='downloaded' (the only
  // status that promises retrievable bytes); 'skipped'/'failed' rows are
  // expected to omit storage_path so re-verifying would just produce
  // noise.
  if (cleaned.download_status === 'downloaded' && created?.id) {
    const verify = await base44.asServiceRole.entities.CommunicationAttachment
      .get(created.id)
      .catch((err) => {
        console.warn(`${LOG} post-create read-back failed for ${created.id}:`, err?.message);
        return null;
      });

    if (verify) {
      const missing = ATTACHMENT_REQUIRED_DOWNLOADED_FIELDS.filter(
        (k) => !verify[k] && cleaned[k],
      );
      if (missing.length > 0) {
        // SCHEMA DRIFT: we sent the field, Base44 read back null.
        console.error(
          `${LOG} SCHEMA DRIFT: row ${created.id} sent ${missing.join(',')} ` +
            `but read back as null. Sent payload: ${JSON.stringify(
              Object.fromEntries(missing.map((k) => [k, cleaned[k]])),
            )}. Check that the CommunicationAttachment entity schema in ` +
            `Base44 includes these fields — schema additions from PR #42 must be ` +
            `published in the entity dashboard for new fields to persist.`,
        );
        // Demote the row to 'failed' so the UI's "downloaded" gate excludes
        // it. Without this, the UI would render a download link that always
        // 500s in getCommunicationAttachmentUrl (no storage_path).
        await base44.asServiceRole.entities.CommunicationAttachment
          .update(created.id, {
            download_status: 'failed',
            download_error: `schema_drift_field_dropped:${missing.join(',')}`,
          })
          .catch((err) => {
            console.warn(
              `${LOG} could not demote ${created.id} to failed status:`,
              err?.message,
            );
          });
      } else {
        console.log(
          `${LOG} row ${created.id} verified: thread_id=${verify.thread_id} ` +
            `storage_path=${verify.storage_path} status=${verify.download_status}`,
        );
      }
    }
  }

  return created;
}

// Helper: always update the webhook log row to a terminal status. Called
// from the main handler's finally block so a row can never get stuck in
// 'pending' regardless of which code path the function exits through.
//
// Lookup priority:
//   1. webhookLogId (passed by resendInboundWebhook in the invocation
//      payload as `_webhook_log_id`) — the only fully reliable key, since
//      Resend's payload.id and data.id can both be null in some payload
//      shapes.
//   2. resendEventId — fallback when invoked by older callers / replays
//      that don't pass _webhook_log_id.
async function updateWebhookLog(base44, { webhookLogId, resendEventId, status, errorMessage }) {
  try {
    const updates = { processing_status: status };
    if (errorMessage) {
      updates.error_message = String(errorMessage).slice(0, 1000);
    }

    if (webhookLogId) {
      await base44.asServiceRole.entities.ResendInboundWebhookLog.update(webhookLogId, updates);
      console.log(`${LOG} updated log_id=${webhookLogId} → status=${status}`);
      return;
    }

    if (resendEventId) {
      const logs = await base44.asServiceRole.entities.ResendInboundWebhookLog.filter({
        resend_event_id: resendEventId,
      });
      if (logs?.length > 0) {
        await base44.asServiceRole.entities.ResendInboundWebhookLog.update(logs[0].id, updates);
        console.log(`${LOG} updated by resend_event_id=${resendEventId} → status=${status}`);
        return;
      }
    }

    console.warn(
      `${LOG} updateWebhookLog: no row found ` +
        `(webhookLogId=${webhookLogId} resendEventId=${resendEventId} status=${status})`,
    );
  } catch (err) {
    console.error(`${LOG} updateWebhookLog failed:`, err.message);
  }
}

// ─── MAIN HANDLER ──────────────────────────────────────────────────────────
Deno.serve(async (req) => {
  if (req.method !== 'POST') {
    return Response.json({ error: 'POST only' }, { status: 405 });
  }

  // All variables the finally block needs are declared up front. `base44`
  // starts as null and is assigned inside the try — this is critical: if
  // createClientFromRequest(req) throws (e.g. on a synthetic
  // asServiceRole.functions.invoke request that lacks user auth headers),
  // the throw is caught below and the finally block's null-guard skips the
  // log update rather than re-throwing.
  let base44 = null;
  let webhookLogId = null;
  let resendEventId = null;
  let processingStatus = 'failed';
  let errorMessage = null;
  let response = null;
  // Tracks a thread we created during this invocation. If the subsequent
  // message create throws, the outer catch deletes this row so we don't
  // leak empty "ghost" threads into the UI. Cleared once the message is
  // successfully persisted.
  let createdThreadIdForCleanup = null;

  try {
    base44 = createClientFromRequest(req);
    const payload = await req.json();

    // resendInboundWebhook passes `_webhook_log_id` so the finally block can
    // mark the exact row this invocation belongs to. Old callers / direct
    // replays may not set it — we fall back to resend_event_id then.
    webhookLogId = payload._webhook_log_id || null;
    resendEventId = payload.id || null;

    const resendApiKey = Deno.env.get('RESEND_API_KEY');

    console.log(`${LOG} received email — webhook_log_id=${webhookLogId} payload_id=${resendEventId}`);
    console.log(`${LOG} Payload keys: ${Object.keys(payload).join(', ')}`);

    // ─── PHASE 1: PARSE WEBHOOK DATA ─────────────────────────────────────────
    const eventType = payload.type || 'unknown';
    const data = payload.data || {};

    if (eventType !== 'email.received') {
      console.log(`${LOG} Skipping non-email.received event: ${eventType}`);
      // The function behaved correctly: received the event, recognized it,
      // and intentionally did no further work. Marking 'success' so the
      // row leaves 'pending' (the schema enum has no 'skipped' value).
      processingStatus = 'success';
      response = Response.json({
        success: true,
        skipped: true,
        reason: 'Not an email.received event',
      });
      return response;
    }

    // Parse metadata fields from webhook payload
    const fromRaw = data.from || payload.from || '';
    // "Name <email@example.com>" or just "email@example.com"
    const fromEmailMatch = fromRaw.match(/<([^>]+)>/);
    const fromEmail = fromEmailMatch ? fromEmailMatch[1] : fromRaw.trim();
    const fromNameRaw = fromEmailMatch ? fromRaw.replace(/<[^>]+>/, '').trim() : '';
    // Only use as name if it's not the same as the email address
    const fromName = (fromNameRaw && fromNameRaw !== fromEmail) ? fromNameRaw : null;

    const toRaw = data.to || payload.to;
    const toEmails = Array.isArray(toRaw) ? toRaw : [toRaw].filter(Boolean);
    const subject = data.subject || payload.subject || '(No Subject)';

    // email_id is the ID needed to fetch content from Resend API
    const emailId = data.email_id || data.id || payload.email_id || null;
    // resendEventId may have been set above from payload.id; fall back to
    // emailId so the log update can find the row when payload.id is null.
    if (!resendEventId) resendEventId = emailId;
    const attachmentCount = Array.isArray(data.attachments) ? data.attachments.length : 0;

    console.log(`${LOG} Parsed: from=${fromEmail}, to=${toEmails.join(',')}, subject="${subject}", email_id=${emailId}`);

    // Validate minimal fields
    if (!fromEmail || toEmails.length === 0) {
      console.warn(`${LOG} Missing from or to email`);
      processingStatus = 'failed';
      errorMessage = 'Missing from or to email';
      response = Response.json({ success: false, error: 'Missing from or to email' });
      return response;
    }

    // ─── PHASE 2: FETCH EMAIL BODY FROM RESEND API ───────────────────────────
    // Resend webhook does NOT include body — must fetch separately via API
    const emailContent = await fetchEmailContent(emailId, resendApiKey);
    const rawTextBody = emailContent.text || '';
    const rawHtmlBody = emailContent.html || '';
    console.log(`${LOG} body_html size: ${rawHtmlBody.length} bytes, body_text size: ${rawTextBody.length} bytes`);

    // Sanitize body_html to stay under Base44's entity field size limit.
    // Normal-size emails pass through unchanged; only oversized ones get
    // their inline-base64 images stripped, quoted history trimmed, and
    // (last resort) hard-truncated. The corresponding attachment files
    // are persisted to Supabase independently by processAttachments, so
    // stripping inline images doesn't lose content — it just removes
    // duplicates.
    const sanitized = sanitizeBodyHtml(rawHtmlBody);
    const finalHtmlBody = sanitized.html;
    const finalTextBody = truncateBodyText(rawTextBody);
    const fetchedHeaders = emailContent.headers || {};

    // Try to get display name from fetched content's from field
    const fetchedFromRaw = emailContent.from || '';
    const fetchedFromMatch = typeof fetchedFromRaw === 'string' ? fetchedFromRaw.match(/<([^>]+)>/) : null;
    const fetchedFromName = fetchedFromMatch ? fetchedFromRaw.replace(/<[^>]+>/, '').trim() : null;
    // Best available display name: fetched > webhook parsed > null
    const displayName = (fetchedFromName && fetchedFromName !== fromEmail) ? fetchedFromName
      : (fromName && fromName !== fromEmail) ? fromName
      : null;

    console.log(`${LOG} Body: text_len=${finalTextBody.length} html_len=${finalHtmlBody.length}`);

    // Threading headers (may come from fetched content)
    const messageId = data.message_id || fetchedHeaders['message-id'] || fetchedHeaders['Message-ID'] || null;
    const inReplyTo = fetchedHeaders['in-reply-to'] || fetchedHeaders['In-Reply-To'] || null;
    const referencesHeader = fetchedHeaders['references'] || fetchedHeaders['References'] || '';
    const references = referencesHeader.split(/[\s,]+/).map(s => s.trim()).filter(Boolean);

    // ─── PHASE 3: DETERMINE DEPARTMENT & USER ROUTING ──────────────────────
    const primaryToEmail = toEmails[0];
    const routing = await determineRouting(base44, primaryToEmail);
    const departmentKey = routing.department;
    const assignedToUserId = routing.assignedToUserId;
    const inboxType = routing.inboxType || 'team';
    console.log(`${LOG} Department: ${departmentKey}, inbox_type: ${inboxType}, Assigned to user: ${assignedToUserId || 'none'}`);

    // ─── PHASE 4: THREADING LOGIC ───────────────────────────────────────────
    let thread = null;

    if (inReplyTo) {
      console.log(`${LOG} Searching by in_reply_to: ${inReplyTo}`);
      thread = await findThreadByMessageId(base44, inReplyTo);
    }

    if (!thread && references.length > 0) {
      for (const refId of references) {
        thread = await findThreadByMessageId(base44, refId);
        if (thread) break;
      }
    }

    // Subject/sender threading is only valid for TEAM threads — for personal
    // threads, two users' inboxes both have department_key='personal' and a
    // shared sender + subject would incorrectly merge into one thread.
    // Personal threads rely on in-reply-to / references threading above; new
    // emails legitimately start new threads.
    if (!thread && departmentKey && inboxType === 'team') {
      console.log(`${LOG} Searching by subject/sender/department`);
      thread = await findThreadBySubjectAndSender(base44, departmentKey, fromEmail, subject);
    }

    console.log(
      `${LOG} to: ${primaryToEmail}`,
      `inReplyTo: ${inReplyTo || 'none'}`,
      `matched thread: ${thread?.id || 'none (will create new)'}`,
      `inbox_type: ${inboxType}`,
      `department: ${departmentKey}`,
    );

    // ─── PHASE 5: ENSURE DEPARTMENT INBOX EXISTS ───────────────────────────
    // Skip entirely for personal inbox threads — they have no department.
    // The departmentKey on a personal thread is the sentinel string
    // 'personal' (so the schema accepts the create), but it does NOT
    // correspond to a real DepartmentInbox row and we must not auto-create
    // one for it.
    if (departmentKey && inboxType !== 'personal') {
      try {
        const inboxes = await base44.asServiceRole.entities.DepartmentInbox.filter({
          department_key: departmentKey,
        });
        if (inboxes.length === 0) {
          // Map department keys to their canonical inbound local-part.
          // Most departments use `${key}@inbox.sacseniorcarecrm.com`, but
          // `placement` uses the external "Senior Advisors" identity.
          const localPartByDept = {
            placement: 'senioradvisors',
            resident_services: 'residentservices',
          };
          const localPart = localPartByDept[departmentKey] || departmentKey;
          await base44.asServiceRole.entities.DepartmentInbox.create({
            name: departmentKey.charAt(0).toUpperCase() + departmentKey.slice(1),
            department_key: departmentKey,
            inbound_email: `${localPart}@inbox.sacseniorcarecrm.com`,
            status: 'active',
          });
          console.log(`${LOG} Created DepartmentInbox for ${departmentKey}`);
        }
      } catch (err) {
        console.error(`${LOG} Failed to create DepartmentInbox:`, err.message);
      }
    }

    // ─── PHASE 6: CREATE / UPDATE THREAD ─────────────────────────────────────
    let threadId;
    // Captured from the matched/created thread for use in attachment
    // auto-linking below. New threads don't have a resident_id; reply
    // threads inherit whatever the existing thread already had.
    let threadResidentId = null;

    // Helper closure so the "create new thread" path can also fire from
    // inside the catch of the update path without duplicating the
    // threadData literal.
    const createFreshThread = async () => {
      console.log(`${LOG} Creating new thread`);
      const threadData = {
        department_key: departmentKey,
        inbox_type: inboxType,
        source_channel: 'email',
        subject: subject,
        normalized_subject: normalizeSubject(subject),
        status: 'open',
        priority: 'normal',
        last_message_at: new Date().toISOString(),
      };
      if (inboxType === 'personal' && assignedToUserId) {
        threadData.assigned_to = assignedToUserId;
      }
      const newThread = await base44.asServiceRole.entities.CommunicationThread.create(threadData);
      console.log(`${LOG} Created thread: ${newThread.id}`);
      return newThread;
    };

    if (thread) {
      console.log(`${LOG} Found existing thread: ${thread.id} — updating last_message_at`);
      try {
        await base44.asServiceRole.entities.CommunicationThread.update(thread.id, {
          last_message_at: new Date().toISOString(),
        });
        threadId = thread.id;
        threadResidentId = thread.resident_id || null;
      } catch (updErr) {
        // The thread looked valid coming out of findThreadByMessageId but
        // its update failed — most likely because it's been deleted between
        // the read and the write. Fall back to creating a fresh thread so
        // the inbound message still lands somewhere visible. Mark it for
        // cleanup so we don't leak an empty thread if the message create
        // also fails downstream.
        console.warn(
          `${LOG} WARNING: thread ${thread.id} update failed — likely deleted: ${updErr?.message}. ` +
            `Falling back to fresh thread.`,
        );
        const newThread = await createFreshThread();
        threadId = newThread.id;
        threadResidentId = newThread.resident_id || null;
        createdThreadIdForCleanup = newThread.id;
      }
    } else {
      const newThread = await createFreshThread();
      threadId = newThread.id;
      threadResidentId = newThread.resident_id || null;
      createdThreadIdForCleanup = newThread.id;
    }

    // ─── PHASE 7: UPSERT CommunicationContact ───────────────────────────────
    // Match case-insensitively against the full contact list so a contact
    // created via the right-side panel (with possibly mixed-case email)
    // matches an inbound email and isn't duplicated.
    try {
      const nameParts = displayName ? displayName.trim().split(/\s+/) : [];
      const firstName = nameParts[0] || fromEmail.split('@')[0];
      const lastName = nameParts.slice(1).join(' ') || '';
      const normalizedFromEmail = (fromEmail || '').toLowerCase().trim();

      const allContacts = await base44.asServiceRole.entities.CommunicationContact.list(
        '-created_date',
        500,
      );
      const existing = (allContacts || []).find(
        (c) => (c.email || '').toLowerCase().trim() === normalizedFromEmail,
      );

      let commContactId;
      if (existing) {
        commContactId = existing.id;
        const existingThreadIds = existing.thread_ids || [];
        const updatedThreadIds = existingThreadIds.includes(threadId)
          ? existingThreadIds
          : [...existingThreadIds, threadId];
        await base44.asServiceRole.entities.CommunicationContact.update(existing.id, {
          last_activity_at: new Date().toISOString(),
          thread_ids: updatedThreadIds,
          first_name: existing.first_name || firstName,
          last_name: existing.last_name || lastName,
        });
        console.log(`${LOG} Updated existing CommunicationContact: ${existing.id}`);
      } else {
        const newContact = await base44.asServiceRole.entities.CommunicationContact.create({
          first_name: firstName,
          last_name: lastName,
          email: normalizedFromEmail,
          source: 'email_inbound',
          thread_ids: [threadId],
          last_activity_at: new Date().toISOString(),
        });
        commContactId = newContact.id;
        console.log(`${LOG} Created new CommunicationContact: ${newContact.id}`);
      }

      await base44.asServiceRole.entities.CommunicationThread.update(threadId, {
        contact_id: commContactId,
      });
    } catch (err) {
      console.error(`${LOG} Failed to upsert CommunicationContact:`, err.message);
    }

    // ─── PHASE 8: CREATE MESSAGE RECORD ─────────────────────────────────────
    const messageRecord = {
      thread_id: threadId,
      channel: 'email',
      direction: 'inbound',
      from_email: fromEmail,
      from_name: displayName || fromEmail,
      to_email: toEmails[0],
      cc: toEmails.slice(1),
      subject: subject,
      body_text: finalTextBody,
      body_html: finalHtmlBody,
      message_id: messageId,
      in_reply_to: inReplyTo || undefined,
      references: references.length > 0 ? references : undefined,
      resend_event_id: resendEventId,
      resend_email_id: emailId,
      attachment_count: attachmentCount,
    };

    // Try the create with the sanitized payload. If Base44 still rejects
    // it for size (rare after sanitization but possible for emails whose
    // body_text alone is huge, or for fields we don't proactively trim
    // like `subject`), retry once with placeholder bodies. The goal is
    // the message ALWAYS ends up in the thread — better a placeholder
    // than a missing message and an orphan thread.
    let message;
    try {
      message = await base44.asServiceRole.entities.CommunicationMessage.create(messageRecord);
      console.log(`${LOG} Created message: ${message.id} | text_len=${finalTextBody.length}`);
    } catch (createErr) {
      const msg = createErr?.message || '';
      const sizeError = /exceeds the maximum allowed size|too large|payload size|413/i.test(msg);
      if (!sizeError) throw createErr;

      console.warn(
        `${LOG} CommunicationMessage.create failed with size error after sanitization — ` +
          `retrying with placeholder bodies: ${msg}`,
      );
      const placeholderRecord = {
        ...messageRecord,
        body_html: '<p style="color:#888;font-style:italic">[Email body too large to store — see attachments]</p>',
        body_text: (finalTextBody || '').slice(0, 5000) ||
          '[Email body too large to store — see attachments]',
      };
      message = await base44.asServiceRole.entities.CommunicationMessage.create(placeholderRecord);
      console.warn(`${LOG} Created message with placeholder bodies: ${message.id}`);
    }
    // The thread now has a message — it's no longer an orphan candidate.
    // Clear the cleanup flag so the catch below doesn't delete a thread
    // that's actually serving as the new home for this inbound email.
    createdThreadIdForCleanup = null;

    // Attachment processing is best-effort: failures of individual
    // attachments are caught inside processAttachments() and persisted as
    // CommunicationAttachment rows with download_status 'skipped'/'failed'.
    // We wrap the whole call in a try/catch as a final belt-and-braces so
    // that an unexpected throw never marks the email itself as failed —
    // the message was already created and the user can still see it.
    try {
      await processAttachments(base44, {
        attachments: emailContent.attachments || [],
        threadId,
        messageId: message.id,
        residentId: threadResidentId,
        emailId,
        resendApiKey,
      });
    } catch (attErr) {
      console.error(`${LOG} processAttachments threw — message still saved without attachments:`, attErr.message, attErr.stack);
    }

    // The webhook log row is now updated by the outer `finally` block via
    // updateWebhookLog(), so the row is guaranteed to leave 'pending'
    // status regardless of which code path we exit through.
    processingStatus = 'success';

    response = Response.json({
      success: true,
      thread_id: threadId,
      message_id: message.id,
      department: departmentKey,
      attachment_count: attachmentCount,
      body_fetched: finalTextBody.length > 0 || finalHtmlBody.length > 0,
    });
    return response;
  } catch (error) {
    console.error(`${LOG} FATAL ERROR:`, error.message, error.stack);
    processingStatus = 'failed';
    errorMessage = error.message;

    // If we created a thread during this invocation but the message create
    // (or anything else after) failed, the thread is now an empty "ghost"
    // that would show in the UI as a thread with no messages. Best-effort
    // delete to keep the inbox clean. Swallow errors from the delete — we
    // already have the original failure to surface.
    if (base44 && createdThreadIdForCleanup) {
      console.warn(
        `${LOG} cleaning up orphan thread ${createdThreadIdForCleanup} ` +
          `because message creation failed before it could be attached`,
      );
      try {
        await base44.asServiceRole.entities.CommunicationThread.delete(createdThreadIdForCleanup);
        console.warn(`${LOG} orphan thread ${createdThreadIdForCleanup} deleted`);
      } catch (cleanupErr) {
        // Some SDK versions / entity configs don't expose .delete. Fall
        // back to marking the thread with a distinguishable status so the
        // UI can hide it. Either way, log so a manual cleanup is possible.
        console.error(
          `${LOG} orphan thread ${createdThreadIdForCleanup} could not be ` +
            `deleted (${cleanupErr?.message}); attempting status='archived' as a marker`,
        );
        try {
          await base44.asServiceRole.entities.CommunicationThread.update(createdThreadIdForCleanup, {
            status: 'archived',
            subject: '[orphan: inbound email failed to attach]',
          });
        } catch (markErr) {
          console.error(`${LOG} could not mark orphan thread either:`, markErr?.message);
        }
      }
    }

    response = Response.json({ success: false, error: error.message }, { status: 500 });
    return response;
  } finally {
    // Update the log row on every successful or caught-failure path so it
    // can never get stuck in 'pending'. The null-guard on `base44` matters
    // when SDK initialization itself threw — without it, finally would
    // re-throw on the missing client, mask the original error, and leave
    // the handler returning undefined to Deno.
    //
    // Skipping `webhookLogId` is also intentional: when the function is
    // invoked outside the resendInboundWebhook → invoke path (e.g. direct
    // replay calls), there's no row to mark and updateWebhookLog would
    // emit a no-op "no row found" warn for every legitimate call.
    if (base44 && (webhookLogId || resendEventId)) {
      await updateWebhookLog(base44, {
        webhookLogId,
        resendEventId,
        status: processingStatus,
        errorMessage,
      });
    } else if (!base44) {
      console.error(
        `${LOG} finally: cannot update webhook log — SDK client never ` +
          `initialized (createClientFromRequest threw). status=${processingStatus} ` +
          `errorMessage=${errorMessage}`,
      );
    }
  }
});