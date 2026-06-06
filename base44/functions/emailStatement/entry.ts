/**
 * emailStatement
 * Sends a statement PDF to a recipient email with audit logging
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    
    // Auth check
    const user = await base44.auth.me();
    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const {
      resident_id,
      to_email,
      cc_email,
      subject,
      body,
      pdf_base64,
      payer_label,
      date_range,
    } = await req.json();

    // Validate inputs
    if (!resident_id || !to_email || !subject || !body || !pdf_base64) {
      return Response.json(
        { error: 'Missing required fields: resident_id, to_email, subject, body, pdf_base64' },
        { status: 400 }
      );
    }

    // Validate email format
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(to_email)) {
      return Response.json({ error: 'Invalid recipient email' }, { status: 400 });
    }
    if (cc_email && !emailRegex.test(cc_email)) {
      return Response.json({ error: 'Invalid CC email' }, { status: 400 });
    }

    // Get resident info for logging
    const residents = await base44.asServiceRole.entities.Resident.filter({ id: resident_id });
    const resident = residents[0];
    if (!resident) {
      return Response.json({ error: 'Resident not found' }, { status: 404 });
    }

    // Convert base64 PDF to buffer
    const pdfBuffer = new Uint8Array(
      atob(pdf_base64)
        .split('')
        .map(c => c.charCodeAt(0))
    );

    // Build email HTML
    const htmlBody = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; line-height: 1.6; color: #333; }
    .container { max-width: 600px; margin: 0 auto; padding: 20px; }
    .header { border-bottom: 2px solid #0066cc; padding-bottom: 10px; margin-bottom: 20px; }
    .footer { border-top: 1px solid #ddd; padding-top: 15px; margin-top: 20px; font-size: 12px; color: #666; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h2>Statement</h2>
      <p><strong>Resident:</strong> ${resident.first_name} ${resident.last_name}</p>
      <p><strong>Payer:</strong> ${payer_label}</p>
      <p><strong>Period:</strong> ${date_range}</p>
    </div>
    <div class="content">
      ${body.replace(/\n/g, '<br>')}
    </div>
    <div class="footer">
      <p><em>This statement was generated and sent automatically. Please see the attached PDF for full details.</em></p>
    </div>
  </div>
</body>
</html>
`;

    // Send via Resend with PDF attachment
    const resendApiKey = Deno.env.get('RESEND_API_KEY');
    if (!resendApiKey) {
      return Response.json({ error: 'RESEND_API_KEY not configured' }, { status: 500 });
    }

    // Extract facility/care home name from payer_label if available, fallback to default
    const fromDisplayName = payer_label || 'Sacramento Senior Care';
    
    const resendPayload = {
      from: `${fromDisplayName} <Billing@sacseniorcarecrm.com>`,
      to: to_email,
      subject: subject,
      html: htmlBody,
      attachments: [
        {
          filename: `Statement-${resident.first_name}-${resident.last_name}.pdf`,
          content: pdf_base64,
        },
      ],
    };

    if (cc_email) {
      resendPayload.cc = [cc_email];
    }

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
      throw new Error(`Resend API error: HTTP ${sendRes.status} — ${errorText}`);
    }

    const responseData = await sendRes.json();

    // Log activity for audit trail
    await base44.asServiceRole.functions.invoke('logStatementEmail', {
      resident_id,
      recipient_email: to_email,
      cc_email: cc_email || null,
      payer_label,
      date_range,
      sent_by: user.email,
      sent_at: new Date().toISOString(),
    });

    return Response.json({
      success: true,
      message: `Statement emailed to ${to_email}`,
      resident_id,
      recipient_email: to_email,
      messageId: responseData.id,
    });

  } catch (error) {
    console.error('[emailStatement] error:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});