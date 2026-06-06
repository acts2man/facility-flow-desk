/**
 * scheduleInvoiceDelivery — INLINED DELIVERY (April 2026)
 *
 * Scheduled automation: processes all queued invoices whose
 * scheduled_send_at has passed. Runs every 5 minutes.
 *
 * All delivery logic is inlined to eliminate inter-function calls.
 * This function generates PDFs and sends emails directly.
 *
 * TODO: This template duplicates generateInvoiceDocument. Consolidate as
 * a separate refactor PR so all invoice PDFs route through the canonical
 * generator.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';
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

async function markFailed(base44, invoice_id, reason) {
  console.error(`[scheduleInvoiceDelivery] FAILED invoice ${invoice_id}: ${reason}`);
  try {
    await base44.asServiceRole.entities.AccountingInvoice.update(invoice_id, {
      delivery_status: 'failed',
      notes: `Delivery failed: ${reason}`,
    });
  } catch {
    // best-effort
  }
}

async function processInvoiceDeliveryInline(base44, invoice) {
  const invoice_id = invoice.id;
  
  try {
    // Skip portal-required invoices
    if (invoice.delivery_status === 'portal_required') {
      console.log(`[scheduleInvoiceDelivery] SKIP invoice=${invoice_id} reason=portal_required`);
      return { success: false, reason: 'Portal upload required' };
    }

    // TEST_MODE: redirect all emails to internal override address
    const testMode = Deno.env.get('TEST_MODE') === 'true';
    const testEmailOverride = Deno.env.get('TEST_EMAIL_OVERRIDE') || null;

    // Resolve delivery email
    const resolvedEmail = invoice.delivery_email;
    const emailToUse = testMode && testEmailOverride ? testEmailOverride : resolvedEmail;

    // Declare emailSource for logging
    const emailSource = (testMode && testEmailOverride) ? 'test_override' : 'invoice_stored';

    if (!emailToUse || !emailToUse.includes('@')) {
      const reason = emailToUse ? `Invalid email address: "${emailToUse}"` : 'No delivery email set on invoice';
      await markFailed(base44, invoice_id, reason);
      return { success: false, error: reason };
    }

    // Generate PDF (inlined)
    console.log(`[scheduleInvoiceDelivery] Generating PDF for invoice=${invoice_id}`);

    let facilityName = "";
    let facilityAddress = "";
    let facilityContact = "";
    let billingEntityDisplayName = "";
    let residentName = "Resident";

    if (invoice.facility_id) {
      const facilities = await base44.asServiceRole.entities.Facility.filter({
        id: invoice.facility_id,
      });
      if (facilities?.length > 0) {
        facilityName = facilities[0].name || "";
        facilityAddress = facilities[0].address || "";
        facilityContact = facilities[0].administrator_contact || "";
        if (facilities[0].billing_entity_id) {
          const entities = await base44.asServiceRole.entities.BillingEntity.filter({
            id: facilities[0].billing_entity_id,
          });
          if (entities?.length > 0) {
            billingEntityDisplayName = entities[0].display_name || "";
          }
        }
      }
    }

    if (invoice.resident_id) {
      const residents = await base44.asServiceRole.entities.Resident.filter({
        id: invoice.resident_id,
      });
      if (residents?.length > 0) {
        residentName = `${residents[0].first_name || ''} ${residents[0].last_name || ''}`.trim() || "Resident";
      }
    }

    const lineItems = await base44.asServiceRole.entities.InvoiceLineItem.filter({
      invoice_id,
    });

    const displayFacilityName = formatFacilityDisplayName(facilityName);
    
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
    pdf.text(invoice.delivery_email || "Email not provided", margin, yPos);
    yPos += 8;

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

    pdf.setFontSize(10);
    pdf.setTextColor(255, 255, 255);
    pdf.setFillColor(0, 51, 102);
    const col1 = margin;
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

    // Build email
    const emailSubject = `Invoice ${invoiceNumber} from ${displayFacilityName}`;
    // Email body uses a labeled Resident: field (matching the PDF's RESIDENT
    // line) so the payer can identify which resident to apply payment to,
    // without relying on inline prose. Body is plain text; the sender call
    // below replaces newlines with <br> for HTML rendering.
    const emailBody = `Dear Valued Client,

Please find your invoice summary below from ${displayFacilityName}.

Resident: ${residentName}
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
            console.warn(`[scheduleInvoiceDelivery] Attachment fetch failed (${attachRes.status}): ${url}`);
          }
        } catch (err) {
          console.warn(`[scheduleInvoiceDelivery] Attachment error: ${err.message} — ${url}`);
        }
      }
    }

    // Send via Pingram
    const pingramApiKey = Deno.env.get('PINGRAM_API_KEY');
    if (!pingramApiKey) {
      const reason = 'PINGRAM_API_KEY not configured';
      await markFailed(base44, invoice_id, reason);
      return { success: false, error: reason };
    }

    if (testMode) {
      console.log(`[scheduleInvoiceDelivery] TEST_MODE — redirecting email from ${resolvedEmail} to ${emailToUse}`);
    }
    console.log(`[scheduleInvoiceDelivery] Sending invoice=${invoice_id} to ${emailToUse} (source: ${emailSource})`);

    const pingramPayload = {
      type: 'sacseniorcarecrm_sms',
      to: {
        id: emailToUse,
        number: '+10000000000',
        email: emailToUse,
      },
      email: {
        subject: emailSubject,
        html: emailBody.replace(/\n/g, '<br>'),
        senderName: displayFacilityName,
        senderEmail: 'noreply@sacseniorcarecrm.com',
      },
      options: {
        email: { attachments },
      },
    };

    const sendRes = await fetch('https://api.pingram.io/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${pingramApiKey}`,
      },
      body: JSON.stringify(pingramPayload),
    });

    if (!sendRes.ok) {
      const errorText = await sendRes.text();
      const reason = `Email provider error: HTTP ${sendRes.status} — ${errorText.slice(0, 300)}`;
      await markFailed(base44, invoice_id, reason);
      return { success: false, error: reason };
    }

    // Mark sent and clear stale error notes
    await base44.asServiceRole.entities.AccountingInvoice.update(invoice_id, {
      delivery_status: 'sent',
      scheduled_send_at: null,
      delivery_email: emailToUse,
      notes: null,
    });

    console.log(`[scheduleInvoiceDelivery] SUCCESS invoice=${invoice_id} sent to ${emailToUse} (source: ${emailSource})`);

    return { success: true, invoice_id, delivery_status: 'sent', email: emailToUse };

  } catch (error) {
    console.error(`[scheduleInvoiceDelivery] Unexpected error on invoice ${invoice.id}: ${error.message}`);
    await markFailed(base44, invoice.id, error.message);
    return { success: false, error: error.message };
  }
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const now = new Date().toISOString();

    // Fetch all queued invoices
    const queuedInvoices = await base44.asServiceRole.entities.AccountingInvoice.filter({
      delivery_status: 'queued',
    });

    if (!queuedInvoices || queuedInvoices.length === 0) {
      return Response.json({
        success: true,
        processed: 0,
        message: 'No queued invoices to process',
      });
    }

    // Filter to invoices whose scheduled_send_at has passed, excluding credit memos
    const dueForSend = queuedInvoices.filter(inv => {
      if (!inv.scheduled_send_at) return false;
      if (inv.invoice_type === 'credit_memo' || inv.status === 'credit_memo') return false;
      return inv.scheduled_send_at <= now;
    });

    if (dueForSend.length === 0) {
      return Response.json({
        success: true,
        processed: 0,
        message: 'No invoices ready to send yet',
      });
    }

    console.log(`[scheduleInvoiceDelivery] ${dueForSend.length} invoice(s) due for delivery`);

    let successCount = 0;
    let failureCount = 0;
    const results = [];

    for (const invoice of dueForSend) {
      console.log(`[scheduleInvoiceDelivery] Processing invoice ${invoice.id} (scheduled_send_at: ${invoice.scheduled_send_at})`);

      const result = await processInvoiceDeliveryInline(base44, invoice);

      if (result.success) {
        successCount++;
        console.log(`[scheduleInvoiceDelivery] ✓ Sent invoice ${invoice.id}`);
        results.push({ invoice_id: invoice.id, status: 'sent' });
      } else {
        failureCount++;
        console.warn(`[scheduleInvoiceDelivery] ✗ Failed invoice ${invoice.id}: ${result.error || result.reason}`);
        results.push({ invoice_id: invoice.id, status: 'failed', error: result.error || result.reason });
      }
    }

    console.log(`[scheduleInvoiceDelivery] Complete: ${successCount} sent, ${failureCount} failed of ${dueForSend.length} due`);

    return Response.json({
      success: true,
      processed: dueForSend.length,
      successCount,
      failureCount,
      message: `Processed ${dueForSend.length} invoice(s): ${successCount} sent, ${failureCount} failed`,
      results,
    });

  } catch (error) {
    console.error(`[scheduleInvoiceDelivery] FATAL: ${error.message}`);
    return Response.json({ error: error.message }, { status: 500 });
  }
});