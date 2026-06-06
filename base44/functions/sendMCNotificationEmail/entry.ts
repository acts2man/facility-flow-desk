/**
 * sendMCNotificationEmail
 * Sends MasterCare move-in notification via Resend
 * Supports TEST_MODE redirection for testing
 * Now with proper attachment support
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();

    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await req.json();
    const { to, cc, bcc, subject, text, html, attachment_url, attachment_filename, resident_id } = body;

    if (!to || !to.includes('@')) {
      return Response.json({ error: 'Invalid or missing recipient email' }, { status: 400 });
    }

    // TEST_MODE: redirect all emails to test override
    const testMode = Deno.env.get('TEST_MODE') === 'true';
    const testEmailOverride = Deno.env.get('TEST_EMAIL_OVERRIDE') || null;

    const finalTo = testMode && testEmailOverride ? testEmailOverride : to;
    const finalCc = testMode && testEmailOverride ? null : cc;
    const finalBcc = testMode && testEmailOverride ? null : bcc;

    if (testMode) {
      console.log(`[sendMCNotificationEmail] TEST_MODE — redirecting from ${to} to ${finalTo}`);
    } else {
      console.log(`[sendMCNotificationEmail] Sending to ${finalTo}${finalCc ? ` (CC: ${finalCc})` : ''}${finalBcc ? ` (BCC: ${finalBcc})` : ''}`);
    }

    const resendApiKey = Deno.env.get('RESEND_API_KEY');
    if (!resendApiKey) {
      return Response.json({ error: 'RESEND_API_KEY not configured' }, { status: 500 });
    }

    // Prepare attachment if provided
    let attachmentData = null;
    if (attachment_url) {
      try {
        console.log(`[sendMCNotificationEmail] Downloading attachment from: ${attachment_url}`);
        const fileRes = await fetch(attachment_url);
        if (!fileRes.ok) {
          throw new Error(`Failed to download attachment: ${fileRes.status}`);
        }
        
        const arrayBuffer = await fileRes.arrayBuffer();
        const bytes = new Uint8Array(arrayBuffer);
        let binary = '';
        const chunkSize = 8192;
        for (let i = 0; i < bytes.length; i += chunkSize) {
          binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
        }
        const base64 = btoa(binary);
        
        attachmentData = {
          filename: attachment_filename || 'document.pdf',
          content: base64,
        };
        console.log(`[sendMCNotificationEmail] Attachment prepared: ${attachment_filename}`);
      } catch (err) {
        console.warn(`[sendMCNotificationEmail] Attachment download failed: ${err.message}`);
        // Continue without attachment rather than failing entire email
      }
    }

    // Determine display name — use care home or facility name if available
    let fromDisplayName = 'Sacramento Senior Care';
    if (typeof text === 'string' && text.length > 0) {
      // Try to extract facility name from email body (pattern: "Facility: Facility Name")
      const facilityMatch = text.match(/Facility:\s*(.+?)(?:\n|$)/);
      if (facilityMatch && facilityMatch[1]) {
        fromDisplayName = facilityMatch[1].trim();
      }
    }

    // Build Resend email payload
    const resendPayload = {
      from: `${fromDisplayName} <Billing@sacseniorcarecrm.com>`,
      to: finalTo,
      subject: subject || 'New resident accepted',
      text: text,
      html: html,
    };

    // Add CC if present
    if (finalCc) {
      resendPayload.cc = [finalCc];
    }

    // Add BCC if present
    if (finalBcc) {
      resendPayload.bcc = [finalBcc];
    }

    // Add attachment if available
    if (attachmentData) {
      resendPayload.attachments = [attachmentData];
    }

    // Send via Resend API
    const sendRes = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${resendApiKey}`,
      },
      body: JSON.stringify(resendPayload),
    });

    if (!sendRes.ok) {
      const errorText = await sendRes.text();
      console.error(`[sendMCNotificationEmail] Resend error: ${sendRes.status} — ${errorText}`);
      return Response.json({
        success: false,
        error: `Email provider error: HTTP ${sendRes.status}`,
      }, { status: 500 });
    }

    const responseData = await sendRes.json();
    console.log(`[sendMCNotificationEmail] SUCCESS sent to ${finalTo}${finalCc && !testMode ? ` (CC: ${finalCc})` : ''}${finalBcc && !testMode ? ` (BCC: ${finalBcc})` : ''} — Message ID: ${responseData.id}`);

    // BillingAuditLog — entity_type is closed-enum, using 'BillingProfile' as
    // the closest fit (the move-in notification is tied to the resident's
    // newly-activated billing profile). Recipient details captured in
    // field_changes for forensic search.
    if (resident_id) {
      try {
        const now = new Date().toISOString();
        await base44.asServiceRole.entities.BillingAuditLog.create({
          resident_id,
          entity_type: 'BillingProfile',
          entity_id: resident_id,
          action: 'created',
          performed_by: user.email || user.full_name || 'system',
          performed_at: now,
          notes: `Move-in notification sent. To: ${finalTo}. CC: ${finalCc || '—'}. BCC: ${finalBcc || '—'}. Subject: ${subject || ''}`,
          field_changes: JSON.stringify({
            event: 'move_in_notification_sent',
            to: finalTo,
            cc: finalCc || null,
            bcc: finalBcc || null,
            subject: subject || null,
            test_mode: testMode === true,
            test_redirect: !!(testMode && testEmailOverride),
            attachment_filename: attachment_filename || null,
            email_id: responseData.id,
          }),
        });
      } catch (auditErr) {
        console.warn(`[sendMCNotificationEmail] BillingAuditLog write failed: ${auditErr.message}`);
      }
    }

    return Response.json({
      success: true,
      sentTo: finalTo,
      cc: finalCc || null,
      bcc: finalBcc || null,
      messageId: responseData.id,
      testMode: testMode,
    });
  } catch (error) {
    console.error(`[sendMCNotificationEmail] ERROR: ${error.message}`);
    return Response.json({ error: error.message }, { status: 500 });
  }
});