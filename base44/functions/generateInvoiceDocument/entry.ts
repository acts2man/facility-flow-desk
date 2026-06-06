/**
 * generateInvoiceDocument (CANONICAL)
 * Single source of truth for ALL invoice PDF generation across the system.
 *
 * Usage:
 * - processInvoiceDelivery calls this
 * - resendInvoice calls this
 * - scheduleInvoiceDelivery calls this
 * - Any Send Now / Resend action calls this
 *
 * Returns: { pdf_base64, facility_name_display, billing_entity_display_name }
 *
 * TODO: processInvoiceDelivery and scheduleInvoiceDelivery still contain
 * inline duplicate jsPDF templates. Consolidate as a separate refactor PR
 * so all three paths route through this function.
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';
import { jsPDF } from 'npm:jspdf@4.0.0';

function formatFacilityDisplayName(rawName) {
  if (!rawName) return '';
  // Strip leading "#23 " prefix
  return rawName.replace(/^#\d+\s*/, '').trim();
}

function cleanNameForPayable(rawName) {
  if (!rawName) return '';
  // Strip leading "#23 " prefix and trailing roman numerals (e.g. "III", "IV", "II")
  return rawName
    .replace(/^#\d+\s*/, '')
    .replace(/\s+(I{1,3}|IV|V?I{0,3}|VI{0,3}|I?X)$/i, '')
    .trim();
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    // No user auth check — this function is called from scheduler (no user context)
    // and from user-initiated flows. Service role handles all data access.

    const { invoice_id } = await req.json();
    if (!invoice_id) {
      return Response.json({ error: 'Missing invoice_id' }, { status: 400 });
    }

    // ── Fetch invoice and all required data ──────────────────────────────────
    const invoices = await base44.asServiceRole.entities.AccountingInvoice.filter({
      id: invoice_id,
    });
    if (!invoices || invoices.length === 0) {
      return Response.json({ error: `Invoice not found: ${invoice_id}` }, { status: 404 });
    }

    const invoice = invoices[0];

    // Fetch facility (source of truth for billing entity and letterhead)
    let facilityName = "";
    let facilityAddress = "";
    let facilityContact = "";
    let billingEntityDisplayName = "";

    if (invoice.facility_id) {
      const facilities = await base44.asServiceRole.entities.Facility.filter({
        id: invoice.facility_id,
      });
      if (facilities && facilities.length > 0) {
        facilityName = facilities[0].name || "";
        facilityAddress = facilities[0].address || "";
        facilityContact = facilities[0].administrator_contact || "";

        // Fetch billing entity from facility (source of truth for "Make checks payable to")
        if (facilities[0].billing_entity_id) {
          const entities = await base44.asServiceRole.entities.BillingEntity.filter({
            id: facilities[0].billing_entity_id,
          });
          if (entities && entities.length > 0) {
            billingEntityDisplayName = entities[0].display_name || "";
          } else {
            console.warn(`[generateInvoiceDocument] BillingEntity ${facilities[0].billing_entity_id} not found for facility ${invoice.facility_id} — will fall back to facility name on PDF`);
          }
        } else {
          console.warn(`[generateInvoiceDocument] Facility ${invoice.facility_id} has no billing_entity_id set — will fall back to facility name on PDF`);
        }
      }
    }

    const cleanDisplayFacilityName = formatFacilityDisplayName(facilityName);

    // Fetch resident for name
    let residentName = "Resident";
    if (invoice.resident_id) {
      const residents = await base44.asServiceRole.entities.Resident.filter({
        id: invoice.resident_id,
      });
      if (residents && residents.length > 0) {
        residentName = `${residents[0].first_name || ''} ${residents[0].last_name || ''}`.trim() || "Resident";
      }
    }

    // Fetch line items and payer alias (for payer-specific PDF sections)
    const [lineItems, payerAliasArr] = await Promise.all([
      base44.asServiceRole.entities.InvoiceLineItem.filter({ invoice_id }),
      invoice.payer_alias_id
        ? base44.asServiceRole.entities.PayerAlias.filter({ id: invoice.payer_alias_id })
        : Promise.resolve([]),
    ]);
    const invoicePayerAlias = payerAliasArr?.[0] || null;
    const isILS = invoicePayerAlias?.canonical === 'ils';

    // ── Generate PDF (canonical layout) ──────────────────────────────────────
    const pdf = new jsPDF();
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const margin = 15;
    let yPos = margin;

    // Letterhead
    pdf.setFontSize(20);
    pdf.setTextColor(0, 51, 102);
    pdf.text(cleanDisplayFacilityName || "Care Facility", margin, yPos);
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

    // Invoice header
    pdf.setFontSize(16);
    pdf.setTextColor(0, 0, 0);
    pdf.text('INVOICE', margin, yPos);
    yPos += 10;

    const rightX = pageWidth - margin - 50;
    pdf.setFontSize(10);
    pdf.text(`Invoice #: ${invoice.number || 'N/A'}`, rightX, yPos); yPos += 5;
    pdf.text(`Date: ${invoice.date || 'N/A'}`, rightX, yPos); yPos += 5;
    pdf.text(`Due Date: ${invoice.due_date || 'N/A'}`, rightX, yPos); yPos += 8;

    // Column layout — declared ahead of any block that references col1
    // (e.g. the ILS block below). Used by line items, totals, and the ILS
    // billing-info banner.
    const col1 = margin;
    const col2 = pageWidth - margin - 60;
    const col3 = pageWidth - margin - 38;
    const col4 = pageWidth - margin;
    const descMaxWidth = col2 - col1 - 6;

    // Bill To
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

    // ILS-specific billing fields block (rendered on PDF before line items)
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

    // Line items table header
    pdf.setFontSize(10);
    pdf.setTextColor(255, 255, 255);
    pdf.setFillColor(0, 51, 102);

    pdf.rect(col1 - 2, yPos - 4, pageWidth - (2 * margin) + 4, 6, 'F');
    pdf.text('Description', col1, yPos);
    pdf.text('Days', col2, yPos);
    pdf.text('Rate', col3, yPos);
    pdf.text('Amount', col4, yPos, { align: 'right' });
    yPos += 7;

    // Line items
    pdf.setFontSize(9);
    pdf.setTextColor(0, 0, 0);
    let subtotal = 0;

    if (Array.isArray(lineItems)) {
      for (let i = 0; i < lineItems.length; i++) {
        const item = lineItems[i];
        // Trust the stored line-item amount when present — it is the authoritative
        // figure that reconciles to invoice.total. Only fall back to
        // quantity*unit_price for legacy rows that never stored an amount.
        // (Recomputing always would zero out any row whose unit_price is 0.)
        const amount = (item.amount != null) ? Number(item.amount) : (item.quantity || 1) * (item.unit_price || 0);
        subtotal += amount;

        // Split description at ' | ' to separate service label from period detail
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

        // Alternating row shading
        if (i % 2 === 0) {
          pdf.setFillColor(248, 249, 250);
          pdf.rect(col1 - 2, yPos - 4, pageWidth - (2 * margin) + 4, rowHeight, 'F');
        }

        // Main description line
        pdf.setTextColor(0, 0, 0);
        pdf.setFontSize(9);
        pdf.text(mainLines, col1, yPos);

        // Period detail on next line(s) in lighter color
        if (periodLines.length > 0) {
          pdf.setTextColor(90, 90, 90);
          pdf.setFontSize(8);
          pdf.text(periodLines, col1, yPos + mainLines.length * lineH);
          pdf.setFontSize(9);
          pdf.setTextColor(0, 0, 0);
        }

        // Days, Rate, Amount columns aligned to top of row
        pdf.text(String(item.quantity || 1), col2, yPos);
        pdf.text(`$${(item.unit_price || 0).toFixed(2)}`, col3, yPos);
        pdf.text(`$${amount.toFixed(2)}`, col4, yPos, { align: 'right' });

        yPos += rowHeight;
      }
    }

    // Totals section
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

    // Payment instructions — always rendered; fall back to cleaned facility name if no billing entity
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

    // Footer
    yPos = pageHeight - 15;
    pdf.setFontSize(8);
    pdf.setTextColor(150, 150, 150);
    pdf.text('Thank you for your business.', margin, yPos);
    pdf.text(`Generated ${new Date().toLocaleString()}`, pageWidth - margin - 70, yPos);

    const pdfBase64 = pdf.output('datauristring').split(',')[1];

    return Response.json({
      success: true,
      invoice_id,
      pdf_base64: pdfBase64,
      facility_name_display: cleanDisplayFacilityName,
      billing_entity_display_name: billingEntityDisplayName,
      resident_name: residentName,
      delivery_email: invoice.delivery_email,
      invoice_number: invoice.number,
      total: invoice.total,
    });

  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});