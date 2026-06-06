/**
 * processInvoiceDelivery — INLINED PDF GENERATION, DIRECT SDK CALLS
 *
 * Sends invoice PDF via email with attachments and updates delivery_status.
 * PDF generation logic is inlined to avoid inter-function SDK call issues.
 * Uses direct SDK entity calls (not asServiceRole) for reliability.
 *
 * TODO: This template duplicates generateInvoiceDocument. Consolidate as
 * a separate refactor PR so all invoice PDFs route through the canonical
 * generator.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

// ─── SYNCED FROM base44/_shared/resolveActor.ts ─────────────────────────
// Keep in sync with the canonical source. Base44 Deno cannot cross-import.
function nameFromUser(user) {
  if (!user) return null;
  if (user.full_name && String(user.full_name).trim()) return String(user.full_name).trim();
  const composed = `${user.first_name || ''} ${user.last_name || ''}`.trim();
  if (composed) return composed;
  if (user.display_name && String(user.display_name).trim()) return String(user.display_name).trim();
  if (user.name && String(user.name).trim()) return String(user.name).trim();
  if (user.id) return `Unknown User (${String(user.id).slice(0, 8)})`;
  return null;
}
async function resolveActor(base44, eventOrUser, functionName, body) {
  const directName = nameFromUser(eventOrUser);
  if (directName) return directName;
  const userId = eventOrUser?.user_id || eventOrUser?.actor_id || eventOrUser?.triggered_by_user_id;
  if (userId) {
    try {
      const users = await base44.asServiceRole.entities.User.filter({ id: userId });
      if (users && users.length > 0) {
        const name = nameFromUser(users[0]);
        if (name) return name;
      }
    } catch { /* fall through */ }
  }
  const actorEmail = body?.data?.updated_by || body?.data?.last_modified_by || body?.data?.modified_by || body?.data?.created_by || body?.data?.last_edited_by;
  if (actorEmail && typeof actorEmail === 'string' && actorEmail.includes('@')) {
    try {
      const users = await base44.asServiceRole.entities.User.filter({ email: actorEmail });
      if (users && users.length > 0) {
        const name = nameFromUser(users[0]);
        if (name) return name;
      }
    } catch { /* fall through */ }
  }
  return `Automation: ${functionName}`;
}
// ─── END SYNCED HELPER ──────────────────────────────────────────────────
import { createClient } from 'npm:@supabase/supabase-js@2';
import { jsPDF } from 'npm:jspdf@4.0.0';

function formatFacilityDisplayName(rawName) {
  if (!rawName) return '';
  return rawName.replace(/^#\d+\s*/, '').trim();
}

function cleanNameForPayable(rawName) {
  if (!rawName) return '';
  return rawName
    .replace(/^#\d+\s*/, '')
    .replace(/\s+(I{1,3}|IV|V?I{0,3}|VI{0,3}|I?X)$/i, '')
    .trim();
}

async function markFailed(base44, invoice_id, reason, currentAttempts = 0) {
  console.error(`[processInvoiceDelivery] FAILED invoice ${invoice_id}: ${reason}`);
  try {
    await base44.entities.AccountingInvoice.update(invoice_id, {
      delivery_status: 'failed',
      delivery_attempts: (currentAttempts || 0) + 1,
      last_delivery_attempted_at: new Date().toISOString(),
      last_delivery_error: String(reason).slice(0, 500),
      notes: `Delivery failed: ${reason}`,
    });
  } catch {
    // best-effort
  }
}

Deno.serve(async (req) => {
  const base44 = createClientFromRequest(req);
  let invoice_id = null;

  try {
    const body = await req.json();
    invoice_id = body.invoice_id;
    const delivery_email = body.delivery_email;

    if (!invoice_id) {
      return Response.json({ error: 'Missing invoice_id' }, { status: 400 });
    }

    console.log(`[processInvoiceDelivery] START invoice=${invoice_id}`);

    // Fetch the invoice
    const invoices = await base44.entities.AccountingInvoice.filter({ id: invoice_id });
    if (!invoices || invoices.length === 0) {
      return Response.json({ error: `Invoice not found: ${invoice_id}` }, { status: 404 });
    }

    const invoice = invoices[0];

    // Skip portal-required invoices
    if (invoice.delivery_status === 'portal_required') {
      console.log(`[processInvoiceDelivery] SKIP invoice=${invoice_id} reason=portal_required`);
      return Response.json({ success: false, reason: 'Portal upload required', invoice_id });
    }

    // Skip invoices whose payer alias requires manual portal upload
    let payerAlias = null;
    if (invoice.payer_alias_id) {
      const aliases = await base44.entities.PayerAlias.filter({ id: invoice.payer_alias_id });
      payerAlias = aliases?.[0] || null;
      if (payerAlias?.requires_manual_portal_upload || payerAlias?.manual_only) {
        console.log(`[processInvoiceDelivery] SKIP invoice=${invoice_id} reason=payer_alias requires manual portal upload (alias: ${payerAlias.alias})`);
        return Response.json({ success: false, reason: 'Payer requires manual portal upload — email delivery skipped', invoice_id });
      }
    }

    // TEST_MODE: redirect all emails to internal override address
    const testMode = Deno.env.get('TEST_MODE') === 'true';
    const testEmailOverride = Deno.env.get('TEST_EMAIL_OVERRIDE') || null;

    // Resolve delivery email
    const resolvedEmail = delivery_email || invoice.delivery_email;
    const emailToUse = testMode && testEmailOverride ? testEmailOverride : resolvedEmail;

    // Declare emailSource for logging
    const emailSource = (testMode && testEmailOverride)
      ? 'test_override'
      : delivery_email
        ? 'explicit_param'
        : 'invoice_stored';

    if (!emailToUse || !emailToUse.includes('@')) {
      const reason = emailToUse ? `Invalid email address: "${emailToUse}"` : 'No delivery email set on invoice';
      await markFailed(base44, invoice_id, reason, invoice.delivery_attempts || 0);
      return Response.json({ success: false, error: reason, invoice_id }, { status: 400 });
    }

    // Mark sending — incremented attempt count happens on success or failure path below.
    await base44.entities.AccountingInvoice.update(invoice_id, {
      delivery_status: 'sending',
      last_delivery_attempted_at: new Date().toISOString(),
    }).catch(() => { /* best-effort; main outcome captured by success/failure update */ });

    // Generate PDF (inlined to avoid inter-function SDK call issues)
    console.log(`[processInvoiceDelivery] Generating PDF for invoice=${invoice_id}`);

    let facilityName = "";
    let facilityAddress = "";
    let facilityContact = "";
    let billingEntityDisplayName = "";
    let residentName = "Resident";
    let payerName = "Valued Client";

    if (invoice.facility_id) {
      const facilities = await base44.entities.Facility.filter({
        id: invoice.facility_id,
      });
      if (facilities?.length > 0) {
        facilityName = facilities[0].name || "";
        facilityAddress = facilities[0].address || "";
        facilityContact = facilities[0].administrator_contact || "";
        if (facilities[0].billing_entity_id) {
          const entities = await base44.entities.BillingEntity.filter({
            id: facilities[0].billing_entity_id,
          });
          if (entities?.length > 0) {
            billingEntityDisplayName = entities[0].display_name || "";
          }
        }
      }
    }

    if (invoice.resident_id) {
      const residents = await base44.entities.Resident.filter({
        id: invoice.resident_id,
      });
      if (residents?.length > 0) {
        residentName = `${residents[0].first_name || ''} ${residents[0].last_name || ''}`.trim() || "Resident";
      }
    }

    // Note: payerName is used only for the email greeting, not for payer identification
    // Keep it as "Valued Client" for professional invoice emails
    // (Don't use payer alias name as that's for internal billing classification)

    const lineItems = await base44.entities.InvoiceLineItem.filter({
      invoice_id,
    });

    const displayFacilityName = formatFacilityDisplayName(facilityName);

    // Sutter-specific routing flags + approver/PO lookup.
    // Declared up here so the PDF Bill To block (further down) and the email
    // body builder (further down still) can both reference them. Moving these
    // earlier prevents a TDZ ReferenceError when the PDF section runs first.
    const isSutter = payerAlias?.canonical === 'sutter';
    let approverName = 'Valentino Walker';
    let poNumber = null;
    if (isSutter && invoice.billing_profile_id) {
      const profiles = await base44.entities.BillingProfile.filter({ id: invoice.billing_profile_id });
      const bp = profiles?.[0];
      if (bp?.approver_name?.trim()) approverName = bp.approver_name.trim();
      poNumber = bp?.purchase_order_number?.trim() || null;
    }

    const pdf = new jsPDF();
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const margin = 15;
    let yPos = margin;

    pdf.setFontSize(20);
    pdf.setTextColor(0, 51, 102);
    pdf.text(displayFacilityName || "Care Facility", margin, yPos);
    yPos += 10;

    pdf.setFontSize(10);
    pdf.setTextColor(100, 100, 100);
    if (facilityAddress) pdf.text(facilityAddress, margin, yPos);
    yPos += 5;
    if (facilityContact) pdf.text(`Contact: ${facilityContact}`, margin, yPos);
    yPos += 8;

    pdf.setDrawColor(200, 200, 200);
    pdf.line(margin, yPos, pageWidth - margin, yPos);
    yPos += 8;

    pdf.setFontSize(16);
    pdf.setTextColor(0, 0, 0);
    pdf.text('INVOICE', margin, yPos);
    yPos += 10;

    const rightX = pageWidth - margin - 50;
    pdf.setFontSize(10);
    pdf.text(`Invoice #: ${invoice.number || 'N/A'}`, rightX, yPos); yPos += 5;
    pdf.text(`Date: ${invoice.date || 'N/A'}`, rightX, yPos); yPos += 5;
    pdf.text(`Due Date: ${invoice.due_date || 'N/A'}`, rightX, yPos); yPos += 8;

    pdf.setFontSize(11);
    pdf.setTextColor(0, 51, 102);
    pdf.text('BILL TO:', margin, yPos);
    yPos += 5;

    pdf.setFontSize(10);
    pdf.setTextColor(0, 0, 0);
    if (isSutter) {
      const billToLines = [
        'Alta Bates Summit Medical Center',
        `Attn: ${approverName}`,
        'c/o Sutter Support Services (Invoices)',
        'P.O. Box 619110',
        'Roseville, CA 95661',
      ];
      for (const line of billToLines) {
        pdf.text(line, margin, yPos);
        yPos += 5;
      }
      yPos += 3;
    } else {
      pdf.text(invoice.delivery_email || "Email not provided", margin, yPos);
      yPos += 8;
    }

    // Resident — identifies who the invoice is FOR. The BILL TO above
    // identifies the payer; this line tells the payer which resident to
    // apply payment to. Critical when multiple residents share a payer.
    pdf.setFontSize(11);
    pdf.setTextColor(0, 51, 102);
    pdf.text('RESIDENT:', margin, yPos);
    yPos += 5;
    pdf.setFontSize(10);
    pdf.setTextColor(0, 0, 0);
    pdf.text(residentName, margin, yPos);
    yPos += 10;

    const isILS = payerAlias?.canonical === 'ils';

    // ILS-specific billing fields block (rendered on PDF before line items)
    const col1 = margin;
    if (isILS) {
      pdf.setFillColor(240, 245, 255);
      pdf.rect(col1 - 2, yPos - 4, pageWidth - (2 * margin) + 4, 22, 'F');
      pdf.setDrawColor(0, 51, 102);
      pdf.rect(col1 - 2, yPos - 4, pageWidth - (2 * margin) + 4, 22, 'S');
      pdf.setFontSize(9);
      pdf.setFont("helvetica", "bold");
      pdf.setTextColor(0, 51, 102);
      pdf.text('ILS BILLING INFORMATION', col1, yPos);
      yPos += 6;
      pdf.setFont("helvetica", "normal");
      pdf.setTextColor(0, 0, 0);
      pdf.text('Service Code: H2022', col1, yPos);
      pdf.text('Modifier: U5', col1 + 60, yPos);
      yPos += 5;
      pdf.text('Place of Service: 13', col1, yPos);
      pdf.text('DX Code: R69', col1 + 60, yPos);
      yPos += 5;
      pdf.setFontSize(8);
      pdf.setTextColor(90, 90, 90);
      pdf.text('Submission deadline: within 90 days of date of service', col1, yPos);
      yPos += 8;
      pdf.setFont("helvetica", "normal");
    }

    pdf.setFontSize(10);
    pdf.setTextColor(255, 255, 255);
    pdf.setFillColor(0, 51, 102);
    const col2 = pageWidth - margin - 60;
    const col3 = pageWidth - margin - 38;
    const col4 = pageWidth - margin;
    const descMaxWidth = col2 - col1 - 6;

    pdf.rect(col1 - 2, yPos - 4, pageWidth - (2 * margin) + 4, 6, 'F');
    pdf.text('Description', col1, yPos);
    pdf.text('Days', col2, yPos);
    pdf.text('Rate', col3, yPos);
    pdf.text('Amount', col4, yPos, { align: 'right' });
    yPos += 7;

    pdf.setFontSize(9);
    pdf.setTextColor(0, 0, 0);
    let subtotal = 0;

    if (Array.isArray(lineItems)) {
      for (let i = 0; i < lineItems.length; i++) {
        const item = lineItems[i];
        const amount = (item.quantity || 1) * (item.unit_price || 0);
        subtotal += amount;

        const rawDesc = item.description || '';
        const sepIdx = rawDesc.indexOf(' | ');
        const mainLabel = formatFacilityDisplayName(
          sepIdx !== -1 ? rawDesc.slice(0, sepIdx).trim() : rawDesc
        );
        const periodLabel = sepIdx !== -1 ? rawDesc.slice(sepIdx + 3).trim() : null;

        const lineH = 5;
        const mainLines = pdf.splitTextToSize(mainLabel, descMaxWidth);
        const periodLines = periodLabel ? pdf.splitTextToSize(periodLabel, descMaxWidth) : [];
        const rowHeight = (mainLines.length + periodLines.length) * lineH + 4;

        if (yPos + rowHeight > pageHeight - 40) { pdf.addPage(); yPos = margin; }

        if (i % 2 === 0) {
          pdf.setFillColor(248, 249, 250);
          pdf.rect(col1 - 2, yPos - 4, pageWidth - (2 * margin) + 4, rowHeight, 'F');
        }

        pdf.setTextColor(0, 0, 0);
        pdf.setFontSize(9);
        pdf.text(mainLines, col1, yPos);

        if (periodLines.length > 0) {
          pdf.setTextColor(90, 90, 90);
          pdf.setFontSize(8);
          pdf.text(periodLines, col1, yPos + mainLines.length * lineH);
          pdf.setFontSize(9);
          pdf.setTextColor(0, 0, 0);
        }

        pdf.text(String(item.quantity || 1), col2, yPos);
        pdf.text(`$${(item.unit_price || 0).toFixed(2)}`, col3, yPos);
        pdf.text(`$${amount.toFixed(2)}`, col4, yPos, { align: 'right' });

        yPos += rowHeight;
      }
    }

    yPos += 5;
    pdf.setDrawColor(200, 200, 200);
    pdf.line(col3 - 5, yPos, pageWidth - margin, yPos);
    yPos += 5;

    const labelCol = col3;
    const amountCol = pageWidth - margin;

    pdf.setFontSize(10);
    pdf.text('Subtotal:', labelCol, yPos);
    pdf.text(`$${(invoice.subtotal || 0).toFixed(2)}`, amountCol, yPos, { align: 'right' });
    yPos += 6;

    if (invoice.tax) {
      pdf.text('Tax:', labelCol, yPos);
      pdf.text(`$${invoice.tax.toFixed(2)}`, amountCol, yPos, { align: 'right' });
      yPos += 6;
    }

    pdf.setFontSize(11);
    pdf.setTextColor(0, 51, 102);
    pdf.text('TOTAL DUE:', labelCol, yPos);
    pdf.setTextColor(0, 0, 0);
    pdf.text(`$${(invoice.total || 0).toFixed(2)}`, amountCol, yPos, { align: 'right' });
    yPos += 10;

    const payableTo = billingEntityDisplayName || cleanNameForPayable(facilityName);
    if (payableTo) {
      pdf.setFontSize(10);
      pdf.setFont("helvetica", "normal");
      pdf.setTextColor(64, 64, 64);
      pdf.text("Make checks payable to:", margin, yPos);
      pdf.setFont("helvetica", "bold");
      pdf.setTextColor(0, 0, 0);
      pdf.text(payableTo, margin, yPos + 5);
      yPos += 14;
    }

    yPos = pageHeight - 15;
    pdf.setFontSize(8);
    pdf.setTextColor(150, 150, 150);
    pdf.text('Thank you for your business.', margin, yPos);
    pdf.text(`Generated ${new Date().toLocaleString()}`, pageWidth - margin - 70, yPos);

    const pdfBase64 = pdf.output('datauristring').split(',')[1];
    const invoiceNumber = invoice.number || 'Draft';
    const total = invoice.total ?? 0;

    // Build email — Sutter gets a specialized HTML body with required routing fields.
    // (isSutter / approverName / poNumber were resolved earlier so the PDF block
    // could use them; reusing those bindings here.)
    const emailSubject = isSutter
      ? `Invoice ${invoiceNumber} — ${residentName} — Sutter Health LOA`
      : `Invoice ${invoiceNumber} from ${displayFacilityName}`;

    const emailBody = isSutter
      ? `<html><body style="font-family: Arial, sans-serif; font-size: 14px; color: #222;">
<p>Dear Sutter Health Accounts Payable,</p>
<p>Please find attached Invoice <strong>${invoiceNumber}</strong> for LOA services rendered.</p>
<table style="border-collapse: collapse; width: 100%; max-width: 500px; margin-bottom: 16px;">
  <tr><td style="padding: 6px 12px; font-weight: bold; background: #f5f5f5;">Resident</td><td style="padding: 6px 12px;">${residentName}</td></tr>
  <tr><td style="padding: 6px 12px; font-weight: bold; background: #f5f5f5;">Sutter Health Location</td><td style="padding: 6px 12px;">${displayFacilityName}</td></tr>
  <tr><td style="padding: 6px 12px; font-weight: bold; background: #f5f5f5;">Approver</td><td style="padding: 6px 12px;">${approverName}</td></tr>
  ${poNumber ? `<tr><td style="padding: 6px 12px; font-weight: bold; background: #f5f5f5;">PO Number</td><td style="padding: 6px 12px;">${poNumber}</td></tr>` : ''}
  <tr><td style="padding: 6px 12px; font-weight: bold; background: #f5f5f5;">Invoice #</td><td style="padding: 6px 12px;">${invoiceNumber}</td></tr>
  <tr><td style="padding: 6px 12px; font-weight: bold; background: #f5f5f5;">Invoice Date</td><td style="padding: 6px 12px;">${invoice.date || 'N/A'}</td></tr>
  <tr><td style="padding: 6px 12px; font-weight: bold; background: #f5f5f5;">Due Date</td><td style="padding: 6px 12px;">${invoice.due_date || 'N/A'}</td></tr>
  <tr><td style="padding: 6px 12px; font-weight: bold; background: #f5f5f5;">Amount Due</td><td style="padding: 6px 12px;"><strong>$${(total || 0).toFixed(2)}</strong></td></tr>
</table>
<p>The invoice PDF is attached as a separate file. Please do not send password-protected files in reply.</p>
<p>Submission is within 90 days of date of service per Sutter Health requirements.</p>
<p>Please contact us with any questions.</p>
<p>Best regards,<br><strong>${displayFacilityName}</strong><br>Sacramento Senior Care</p>
</body></html>`
      : `Dear ${payerName},

Please find your invoice summary below for ${residentName} from ${displayFacilityName}.

Invoice #: ${invoiceNumber}
Date: ${invoice.date || 'N/A'}
Due Date: ${invoice.due_date || 'N/A'}
Amount Due: $${(total || 0).toFixed(2)}

Please contact us if you have any questions.

Best regards,
${displayFacilityName}`.trim();

    // Attachments
    const attachments = [
      {
        filename: `Invoice-${invoiceNumber}.pdf`,
        content: pdfBase64,
        contentType: 'application/pdf',
      },
    ];

    if (Array.isArray(invoice.attachment_urls) && invoice.attachment_urls.length > 0) {
      const supabaseUrl = Deno.env.get('SUPABASE_URL');
      const supabaseKey = Deno.env.get('SUPABASE_KEY');
      const supabase = supabaseUrl && supabaseKey ? createClient(supabaseUrl, supabaseKey) : null;

      for (const url of invoice.attachment_urls) {
        try {
          let fetchUrl = url;

          if (supabase && url.includes('/storage/v1/object/')) {
            const storageMatch = url.match(/\/storage\/v1\/object\/(?:public\/)?([^/]+)\/(.+)/);
            if (storageMatch) {
              const bucket = storageMatch[1];
              const path = storageMatch[2].split('?')[0];
              const { data: signedData, error: signErr } = await supabase.storage
                .from(bucket)
                .createSignedUrl(path, 300);
              if (!signErr && signedData?.signedUrl) {
                fetchUrl = signedData.signedUrl;
              }
            }
          }

          const attachRes = await fetch(fetchUrl);
          if (attachRes.ok) {
            const buffer = await attachRes.arrayBuffer();
            const bytes = new Uint8Array(buffer);
            let binary = '';
            const chunkSize = 8192;
            for (let i = 0; i < bytes.length; i += chunkSize) {
              binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
            }
            const base64 = btoa(binary);
            const cleanUrl = url.split('?')[0];
            const filename = decodeURIComponent(cleanUrl.split('/').pop()) || 'attachment';
            attachments.push({
              filename,
              content: base64,
              contentType: attachRes.headers.get('content-type') || 'application/octet-stream',
            });
          } else {
            console.warn(`[processInvoiceDelivery] Attachment fetch failed (${attachRes.status}): ${url}`);
          }
        } catch (err) {
          console.warn(`[processInvoiceDelivery] Attachment error: ${err.message} — ${url}`);
        }
      }
    }

    // Send via Resend
    const resendApiKey = Deno.env.get('RESEND_API_KEY');
    if (!resendApiKey) {
      const reason = 'RESEND_API_KEY not configured';
      await markFailed(base44, invoice_id, reason, invoice.delivery_attempts || 0);
      return Response.json({ success: false, error: reason, invoice_id }, { status: 500 });
    }

    if (testMode) {
      console.log(`[processInvoiceDelivery] TEST_MODE — redirecting email from ${resolvedEmail} to ${emailToUse}`);
    }
    console.log(`[processInvoiceDelivery] Sending invoice=${invoice_id} to ${emailToUse} (source: ${emailSource})`);

    // Build Resend payload with attachments
    // Use facility display name as the "from" name (with billing email address)
    const fromDisplayName = displayFacilityName || 'Sacramento Senior Care';
    
    const resendPayload = {
      from: `${fromDisplayName} <Billing@sacseniorcarecrm.com>`,
      to: emailToUse,
      subject: emailSubject,
      html: isSutter ? emailBody : emailBody.replace(/\n/g, '<br>'),
      attachments: attachments.map(att => ({
        filename: att.filename,
        content: att.content,
      })),
    };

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
      const reason = `Email provider error: HTTP ${sendRes.status} — ${errorText.slice(0, 300)}`;
      await markFailed(base44, invoice_id, reason, invoice.delivery_attempts || 0);
      return Response.json({ success: false, error: reason, invoice_id }, { status: 500 });
    }

    const responseData = await sendRes.json();
    const nowIso = new Date().toISOString();

    // Mark sent and clear stale error notes
    await base44.entities.AccountingInvoice.update(invoice_id, {
      delivery_status: 'sent',
      delivery_attempts: (invoice.delivery_attempts || 0) + 1,
      last_delivery_attempted_at: nowIso,
      last_delivery_error: null,
      delivered_at: nowIso,
      delivery_method: 'email',
      scheduled_send_at: null,
      delivery_email: emailToUse,
      notes: null,
    });

    // Audit: invoice delivered
    await base44.asServiceRole.entities.BillingAuditLog.create({
      resident_id: invoice.resident_id || null,
      entity_type: 'Invoice',
      entity_id: invoice_id,
      action: 'edited',
      field_changes: JSON.stringify({
        action: 'invoice_delivered',
        delivery_email: emailToUse,
        invoice_number: invoice.number,
        message_id: responseData.id,
      }),
      performed_by: await resolveActor(base44, null, 'processInvoiceDelivery'),
      performed_at: new Date().toISOString(),
      notes: `Invoice ${invoice.number} delivered to ${emailToUse}`,
    }).catch(() => {});

    console.log(`[processInvoiceDelivery] SUCCESS invoice=${invoice_id} sent to ${emailToUse} (source: ${emailSource}) — Message ID: ${responseData.id}`);

    return Response.json({
      success: true,
      invoice_id,
      delivery_status: 'sent',
      email: emailToUse,
      messageId: responseData.id,
    });

  } catch (error) {
    console.error(`[processInvoiceDelivery] UNEXPECTED ERROR invoice=${invoice_id}: ${error.message}`);
    if (invoice_id) {
      let attempts = 0;
      try {
        const fetched = await base44.entities.AccountingInvoice.filter({ id: invoice_id });
        attempts = fetched?.[0]?.delivery_attempts || 0;
      } catch { /* best-effort */ }
      await markFailed(base44, invoice_id, error.message, attempts);
    }
    return Response.json({ error: error.message }, { status: 500 });
  }
});