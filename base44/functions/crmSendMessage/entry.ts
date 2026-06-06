// Force redeploy: 2026-05-04
/**
 * crmSendMessage
 * Sends email via Resend (with department display name, reply-to, and professional signature),
 * or SMS via Pingram. Logs the sending user for audit in CommunicationMessage.
 *
 * Body: { type: "sms"|"email", to_phone, to_email, contact_name, conversation_id,
 *         text, subject, from_email, from_display_name, reply_to_email, sender_name, thread_id }
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const DEPARTMENT_DISPLAY_NAMES = {
  "billing@sacseniorcarecrm.com":              "Billing Department",
  "admissions@sacseniorcarecrm.com":           "Admissions Department",
  "support@sacseniorcarecrm.com":              "Support Department",
  // Placement department's external identity is "Senior Advisors".
  "senioradvisors@inbox.sacseniorcarecrm.com": "Senior Advisors",
  "placement@sacseniorcarecrm.com":            "Senior Advisors",
  "records@sacseniorcarecrm.com":              "Records Department",
  "accounting@inbox.sacseniorcarecrm.com":     "Accounting Department",
  "residentservices@inbox.sacseniorcarecrm.com": "Resident Services",
};

// Set of all known department From addresses used to classify outbound mail
// as a TEAM (department) thread vs a PERSONAL inbox thread. The classification
// is purely a function of the From address — never the sender's department
// membership — so a multi-dept user choosing their personal inbox produces a
// purely personal thread (no department badge).
const DEPARTMENT_KEY_BY_FROM_EMAIL: Record<string, string> = {
  "billing@sacseniorcarecrm.com":              "billing",
  "admissions@sacseniorcarecrm.com":           "admissions",
  "support@sacseniorcarecrm.com":              "support",
  "senioradvisors@inbox.sacseniorcarecrm.com": "placement",
  "placement@sacseniorcarecrm.com":            "placement",
  "records@sacseniorcarecrm.com":              "records",
  "accounting@sacseniorcarecrm.com":           "accounting",
  "accounting@inbox.sacseniorcarecrm.com":     "accounting",
  "residentservices@inbox.sacseniorcarecrm.com": "resident_services",
  "management@sacseniorcarecrm.com":           "management",
  "admin@sacseniorcarecrm.com":                "admin",
};

// reply_to is the public-facing department email (not the inbound inbox)
// so replies from recipients land back in the correct department inbox via Resend routing
const DEPARTMENT_REPLY_TO = {
  "billing@sacseniorcarecrm.com":              "billing@sacseniorcarecrm.com",
  "admissions@sacseniorcarecrm.com":           "admissions@sacseniorcarecrm.com",
  "support@sacseniorcarecrm.com":              "support@sacseniorcarecrm.com",
  // Placement replies go to the senioradvisors@ inbound address.
  "senioradvisors@inbox.sacseniorcarecrm.com": "senioradvisors@inbox.sacseniorcarecrm.com",
  "placement@sacseniorcarecrm.com":            "senioradvisors@inbox.sacseniorcarecrm.com",
  "records@sacseniorcarecrm.com":              "records@sacseniorcarecrm.com",
  "accounting@inbox.sacseniorcarecrm.com":     "accounting@inbox.sacseniorcarecrm.com",
  "residentservices@inbox.sacseniorcarecrm.com": "residentservices@inbox.sacseniorcarecrm.com",
};

function escapeHtml(s: string): string {
  return (s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Build the outbound email HTML.
 *
 * Combines the structured-options API (which preserves rich text from the
 * compose editor — Bug 3) with main's polished navy-header / blue-bar /
 * gray-footer card design. Outlook-safe: 600px table layout, all inline
 * styles, no flexbox / grid / CSS variables.
 *
 * @param opts.bodyHtml — rich HTML from the compose editor. When non-empty
 *   it's inserted as-is so bold/italic/underline/lists/links from the
 *   compose toolbar reach the recipient unchanged.
 * @param opts.bodyText — plain-text fallback used only when bodyHtml is empty.
 * @param opts.senderName — actual person sending (the logged-in CRM user)
 * @param opts.senderTitle — optional job title to render in the signature
 * @param opts.senderPhone — optional phone number for the signature
 * @param opts.departmentDisplayName — outbound display identity, e.g.
 *   "Senior Advisors" for placement.
 * @param opts.fromEmail — From address shown in the signature.
 * @param opts.companyName — header bar label (default "Sacramento Senior Care").
 */
function buildEmailHtml(opts: {
  bodyHtml?: string;
  bodyText: string;
  senderName: string;
  senderTitle?: string;
  senderPhone?: string;
  departmentDisplayName: string;
  fromEmail: string;
  companyName?: string;
}): string {
  const {
    bodyHtml,
    bodyText,
    senderName,
    senderTitle,
    senderPhone,
    departmentDisplayName,
    fromEmail,
    companyName = "Sacramento Senior Care",
  } = opts;

  // Use the rich HTML body when present; otherwise convert plain text to
  // line-break HTML with escaping. NEVER pass bodyText through when
  // bodyHtml is set — that would strip the formatting (Bug 3).
  const bodyContent = (bodyHtml && bodyHtml.trim())
    ? bodyHtml
    : escapeHtml(bodyText || '').replace(/\n/g, '<br>');

  const safeSender = escapeHtml(senderName);
  const safeTitle = senderTitle ? escapeHtml(senderTitle) : '';
  const safeDept = escapeHtml(departmentDisplayName);
  const safeFrom = escapeHtml(fromEmail);
  const safePhone = senderPhone ? escapeHtml(senderPhone) : '';
  const safeCompany = escapeHtml(companyName);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
</head>
<body style="margin:0;padding:0;background-color:#f4f6f8;font-family:Arial,Helvetica,sans-serif;">

  <!-- Outer wrapper -->
  <table width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f4f6f8;padding:32px 0;">
    <tr>
      <td align="center">

        <!-- Card -->
        <table width="600" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;width:100%;background-color:#ffffff;border-radius:8px;box-shadow:0 1px 4px rgba(0,0,0,0.10);overflow:hidden;">

          <!-- Header bar -->
          <tr>
            <td style="background-color:#1e3a5f;padding:20px 32px;">
              <span style="font-size:18px;font-weight:700;color:#ffffff;letter-spacing:0.3px;">${safeCompany}</span>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding:36px 32px 28px;font-size:15px;line-height:1.7;color:#1a1a1a;text-align:left;">
              ${bodyContent}
            </td>
          </tr>

          <!-- Divider -->
          <tr>
            <td style="padding:0 32px;">
              <hr style="border:none;border-top:1px solid #e5e7eb;margin:0;" />
            </td>
          </tr>

          <!-- Signature -->
          <tr>
            <td style="padding:24px 32px 32px;">
              <table cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td style="width:4px;background-color:#2563eb;border-radius:2px;">&nbsp;</td>
                  <td style="padding-left:16px;">
                    <div style="font-size:15px;font-weight:700;color:#1a1a1a;margin-bottom:3px;">${safeSender}</div>
                    ${safeTitle ? `<div style="font-size:13px;color:#6b7280;margin-bottom:2px;">${safeTitle}${safeDept ? ` · ${safeDept}` : ''}</div>` : safeDept ? `<div style="font-size:13px;color:#6b7280;margin-bottom:2px;">${safeDept}</div>` : ''}
                    <div style="font-size:13px;color:#6b7280;margin-bottom:6px;">${safeCompany}</div>
                    <a href="mailto:${safeFrom}" style="font-size:13px;color:#2563eb;text-decoration:none;">${safeFrom}</a>${safePhone ? ` <span style="font-size:13px;color:#6b7280;">&nbsp;·&nbsp; ${safePhone}</span>` : ''}
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color:#f9fafb;padding:16px 32px;border-top:1px solid #e5e7eb;">
              <p style="margin:0;font-size:11px;color:#9ca3af;line-height:1.6;">
                This email and any attachments are confidential and intended solely for the addressee.
                If you have received this email in error, please notify the sender immediately and delete it from your system.
              </p>
            </td>
          </tr>

        </table>
        <!-- /Card -->
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/**
 * Look up an existing CommunicationContact by email (case-insensitive,
 * trimmed) or create one. Always returns a contact id and ensures the
 * given thread_id is attached to the contact's thread_ids list.
 *
 * Used by both inbound (processInboundEmail mirrors this logic) and
 * outbound (this file) paths so contacts are shared globally — a contact
 * created in Department A is recognized when a message is sent from
 * Department B.
 */
async function upsertContactForEmail(
  base44: any,
  email: string,
  threadId: string,
  fallbackName?: string,
): Promise<string | null> {
  const normalized = (email || '').toLowerCase().trim();
  if (!normalized || !threadId) return null;

  try {
    // Pull a generous batch and match in JS so trailing whitespace / case
    // mismatches in stored records don't cause duplicates.
    const candidates = await base44.asServiceRole.entities.CommunicationContact.list(
      '-created_date',
      500,
    );
    const existing = (candidates || []).find(
      (c: any) => (c.email || '').toLowerCase().trim() === normalized,
    );

    let contactId: string;
    if (existing) {
      const ids = existing.thread_ids || [];
      const next = ids.includes(threadId) ? ids : [...ids, threadId];
      await base44.asServiceRole.entities.CommunicationContact.update(existing.id, {
        thread_ids: next,
        last_activity_at: new Date().toISOString(),
      });
      contactId = existing.id;
    } else {
      const nameParts = (fallbackName || '').trim().split(/\s+/).filter(Boolean);
      const firstName = nameParts[0] || normalized.split('@')[0] || '';
      const lastName = nameParts.slice(1).join(' ') || '';
      const created = await base44.asServiceRole.entities.CommunicationContact.create({
        first_name: firstName,
        last_name: lastName,
        email: normalized,
        source: 'email_outbound',
        thread_ids: [threadId],
        last_activity_at: new Date().toISOString(),
      });
      contactId = created.id;
    }

    // Attach to the thread so the right-side contact panel finds it.
    await base44.asServiceRole.entities.CommunicationThread.update(threadId, {
      contact_id: contactId,
    });
    return contactId;
  } catch (err) {
    console.error('[crmSendMessage] upsertContactForEmail failed:', (err as Error).message);
    return null;
  }
}

/**
 * Generate an RFC 5322 Message-ID for an outbound email. The recipient's mail
 * client copies this value into the In-Reply-To and References headers of any
 * reply, which lets processInboundEmail thread the reply back to the original
 * outbound CommunicationMessage instead of starting a new thread (Bug 1).
 *
 * The threadId prefix is purely diagnostic — the lookup matches on the full
 * Message-ID, not by parsing.
 */
function generateMessageId(threadId: string): string {
  const ts = Date.now();
  const rand = Math.random().toString(36).slice(2, 10);
  return `<${threadId}.${ts}.${rand}@inbox.sacseniorcarecrm.com>`;
}

/**
 * Classify an outbound From address as either a department (team) inbox or a
 * user's personal inbox. The user's department membership is intentionally
 * NOT consulted — only the From address determines the thread's identity
 * (Bug 2). A user in Accounting who sends from their personal inbox produces
 * a personal thread with NO department badge.
 */
async function resolveOutboundInbox(
  base44: any,
  user: any,
  fromEmail: string,
): Promise<{ inboxType: 'team' | 'personal'; departmentKey: string; assignedToUserId: string | null }> {
  // Personal threads use the sentinel string 'personal' as their
  // department_key (never null) because the CommunicationThread schema
  // requires department_key to be a string and rejected null with a 422.
  // All UI gates on `inbox_type === 'personal'`, not on department_key, so
  // the sentinel is invisible to users.
  const PERSONAL_DEPT = 'personal';

  const lower = (fromEmail || '').toLowerCase().trim();
  if (!lower) {
    return { inboxType: 'personal', departmentKey: PERSONAL_DEPT, assignedToUserId: user?.id || null };
  }

  // Department address → team thread, no assignee
  const matchedDept = DEPARTMENT_KEY_BY_FROM_EMAIL[lower];
  if (matchedDept) {
    return { inboxType: 'team', departmentKey: matchedDept, assignedToUserId: null };
  }

  // Personal inbox of the sending user
  if (user?.inbox_email && user.inbox_email.toLowerCase().trim() === lower) {
    return { inboxType: 'personal', departmentKey: PERSONAL_DEPT, assignedToUserId: user.id };
  }

  // Personal inbox of some other user (e.g. impersonation / View-As).
  // Use User.list with an explicit limit — `.filter({})` defaulted to a
  // small page that silently excluded later-created users (mirrors the
  // inbound fix in processInboundEmail.determineRouting).
  try {
    const users = await base44.asServiceRole.entities.User.list('-created_date', 500);
    const owner = (users || []).find(
      (u: any) => u.inbox_email && u.inbox_email.toLowerCase().trim() === lower,
    );
    if (owner) {
      return { inboxType: 'personal', departmentKey: PERSONAL_DEPT, assignedToUserId: owner.id };
    }
  } catch (err) {
    console.error('[crmSendMessage] resolveOutboundInbox user lookup failed:', (err as Error).message);
  }

  // Unknown sender — treat as personal owned by the calling user so it lands
  // somewhere visible rather than a phantom team inbox.
  return { inboxType: 'personal', departmentKey: PERSONAL_DEPT, assignedToUserId: user?.id || null };
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const {
      type,
      to_phone,
      to_email,
      contact_name,
      conversation_id,
      text,
      subject,
      from_email,
      from_display_name,
      reply_to_email,
      thread_id,
      cc,
      bcc,
      attachment_urls,
      // body_html carries the rich-text HTML produced by the compose
      // editor (bold/italic/underline/lists/links). It MUST be passed
      // through to Resend as the `html` body — converting from the
      // plain-text `text` field strips the formatting (bug 3).
      body_html,
    } = await req.json();

    if (!type || !text || !conversation_id) {
      return Response.json({ error: 'Missing required fields: type, text, conversation_id' }, { status: 400 });
    }

    // Diagnostic: confirm body_html actually arrived from the client.
    console.log(
      '[crmSendMessage] received body_html present:',
      !!body_html,
      'length:', (body_html || '').length,
    );



    // Sender info from the authenticated user — prefer first+last name over full_name
    // because full_name is sometimes set to the login username (e.g. "sacramentoseniorcare1")
    const senderName = (user.first_name || user.last_name)
      ? `${user.first_name || ""} ${user.last_name || ""}`.trim()
      : (user.full_name && !user.full_name.includes("@") && !user.full_name.includes("_") ? user.full_name : null)
        || user.email
        || "Staff";

    if (type === 'email') {
      if (!to_email) return Response.json({ error: 'to_email required for email' }, { status: 400 });

      const resendKey = Deno.env.get('RESEND_API_KEY');
      if (!resendKey) return Response.json({ error: 'RESEND_API_KEY not configured' }, { status: 500 });

      const senderEmail = from_email || 'noreply@sacseniorcarecrm.com';
      const displayName = from_display_name || DEPARTMENT_DISPLAY_NAMES[senderEmail] || "Sacramento Senior Care";
      // Billing always forces reply-to back to billing@sacseniorcarecrm.com regardless of caller-supplied value
      const replyTo = senderEmail === 'billing@sacseniorcarecrm.com'
        ? 'billing@sacseniorcarecrm.com'
        : (reply_to_email || DEPARTMENT_REPLY_TO[senderEmail] || senderEmail);

      // Pull the actual logged-in user's profile fields (job title, phone)
      // so the signature reflects who actually sent the message — not the
      // department. The display name in the From header still shows the
      // department brand for team threads.
      const senderTitle = (user as any).job_title || (user as any).title || '';
      const senderPhone = (user as any).phone || (user as any).phone_number || '';

      const htmlBody = buildEmailHtml({
        bodyHtml: body_html,
        bodyText: text || '',
        senderName,
        senderTitle,
        senderPhone,
        departmentDisplayName: displayName,
        fromEmail: senderEmail,
      });
      // Diagnostic: confirm the rendered email actually contains the
      // rich-text HTML when the client sent it (Bug 2 trace point #2).
      console.log(
        '[crmSendMessage] htmlBody length:', htmlBody.length,
        'usedBodyHtml:', !!(body_html && body_html.trim()),
      );

      // Generate a custom Message-ID so the recipient's reply (which copies
      // this value into In-Reply-To / References) can be matched back to this
      // outbound CommunicationMessage by processInboundEmail (Bug 1).
      const outboundMessageId = generateMessageId(thread_id || conversation_id);

      // Classify the thread by the actual From address — never by the
      // sender's department membership (Bug 2).
      const inboxRouting = await resolveOutboundInbox(base44, user, senderEmail);

      console.log(
        '[crmSendMessage] from:', senderEmail,
        '→ inbox_type:', inboxRouting.inboxType,
        'department:', inboxRouting.departmentKey,
        'Message-ID:', outboundMessageId,
      );

      const resendRes = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${resendKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: `${displayName} <${senderEmail}>`,
          to: [to_email],
          reply_to: replyTo,
          subject: subject || '(no subject)',
          html: htmlBody,
          text: `${text}\n\n--\n${displayName}\nSacramento Senior Care\n${senderEmail}`,
          headers: { 'Message-ID': outboundMessageId },
          ...(cc && { cc: cc.split(',').map(e => e.trim()).filter(Boolean) }),
          ...(bcc && { bcc: bcc.split(',').map(e => e.trim()).filter(Boolean) }),
          ...(attachment_urls?.length ? {
            attachments: await Promise.all(attachment_urls.map(async (url) => {
              const filename = url.split('/').pop().split('?')[0] || 'attachment';
              const res = await fetch(url);
              const buf = await res.arrayBuffer();
              const bytes = new Uint8Array(buf);
              let binary = '';
              for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
              const base64 = btoa(binary);
              return { filename, content: base64 };
            }))
          } : {}),
        }),
      });

      const resendData = await resendRes.json();
      if (!resendRes.ok) {
        console.error('[crmSendMessage] Resend error:', JSON.stringify(resendData));
        return Response.json({ error: resendData.message || 'Resend failed' }, { status: 500 });
      }

      console.log(`[crmSendMessage] Email sent via Resend by ${senderName}: ${resendData.id} → ${to_email}`);

      // Persist to CRMMessage for legacy compatibility
      await base44.asServiceRole.entities.CRMMessage.create({
        conversation_id,
        contact_name: contact_name || '',
        contact_email: to_email,
        type: 'email',
        direction: 'outbound',
        text,
        subject: subject || '',
        sent_at: new Date().toISOString(),
      });

      // Also write to CommunicationMessage so it shows in the thread with sender info
      if (thread_id) {
        await base44.asServiceRole.entities.CommunicationMessage.create({
          thread_id,
          channel: 'email',
          direction: 'outbound',
          from_email: senderEmail,
          from_name: senderName,  // stored for internal CRM audit only — not sent in the email
          to_email,
          subject: subject || '',
          body_text: text,
          // Persist the rich HTML so the in-CRM thread view can render the
          // same formatting the recipient saw, not a flattened plain-text version.
          body_html: body_html || '',
          // Persist the Message-ID we set on the outbound headers so the
          // matching lookup in processInboundEmail (which queries
          // CommunicationMessage.message_id against incoming In-Reply-To /
          // References values) can thread replies back here (Bug 1).
          message_id: outboundMessageId,
          resend_email_id: resendData.id || '',
          attachment_count: attachment_urls?.length || 0,
        });

        // Reconcile the thread's inbox_type / department_key with the actual
        // From address. The client-side thread create already does this, but
        // mirror it server-side as defense-in-depth so any caller that
        // bypasses ComposeEmailModal still produces correctly-classified
        // threads (Bug 2).
        try {
          const threadPatch: Record<string, unknown> = {
            inbox_type: inboxRouting.inboxType,
            department_key: inboxRouting.departmentKey,
          };
          if (inboxRouting.inboxType === 'personal') {
            threadPatch.assigned_to = inboxRouting.assignedToUserId;
          }
          await base44.asServiceRole.entities.CommunicationThread.update(thread_id, threadPatch);
        } catch (err) {
          console.error('[crmSendMessage] thread inbox reconcile failed:', (err as Error).message);
        }

        // Bug 4: ensure the thread is linked to a global CommunicationContact
        // for the recipient. Lookup by email is case-insensitive — a contact
        // created in any department is reused, never duplicated.
        const linkedContactId = await upsertContactForEmail(base44, to_email, thread_id, contact_name);
        console.log(
          '[crmSendMessage] upsertContactForEmail result for',
          to_email, '→ contact_id:', linkedContactId,
        );
      }

      return Response.json({ success: true, resend_id: resendData.id, sender: senderName });

    } else if (type === 'sms') {
      if (!to_phone) return Response.json({ error: 'to_phone required for SMS' }, { status: 400 });

      const pingramKey = Deno.env.get('PINGRAM_API_KEY');
      if (!pingramKey) return Response.json({ error: 'PINGRAM_API_KEY not configured' }, { status: 500 });

      const { Pingram } = await import('npm:pingram');
      const pingram = new Pingram({ apiKey: pingramKey, baseUrl: 'https://api.pingram.io' });

      const digitsOnly = to_phone.replace(/\D/g, '');
      const e164Phone = digitsOnly.startsWith('1') ? `+${digitsOnly}` : `+1${digitsOnly}`;

      const pingramResult = await pingram.send({
        type: 'sacseniorcarecrm_sms',
        to: { id: e164Phone, number: e164Phone },
        sms: { message: text },
      });

      console.log(`[crmSendMessage] SMS sent via Pingram by ${senderName} → ${e164Phone}`);

      await base44.asServiceRole.entities.CRMMessage.create({
        conversation_id,
        contact_name: contact_name || '',
        contact_phone: to_phone,
        type: 'sms',
        direction: 'outbound',
        text,
        sent_at: new Date().toISOString(),
        pingram_message_id: pingramResult?.id || pingramResult?.messageId || '',
      });

      return Response.json({ success: true });

    } else {
      return Response.json({ error: `Unsupported type: ${type}` }, { status: 400 });
    }

  } catch (error) {
    console.error('[crmSendMessage]', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});