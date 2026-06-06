/**
 * generateStatementDocument (CANONICAL)
 * Generates statement PDF in exact layout: letterhead → STATEMENT title → TO/metadata → aging → ledger table → footer
 * 
 * Usage:
 * - StatementsTab calls this for PDF download
 * 
 * Returns: { pdf_base64, statement_number, ... }
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';
import { jsPDF } from 'npm:jspdf@4.0.0';

function formatFacilityDisplayName(rawName) {
  if (!rawName) return '';
  return rawName.replace(/^#\d+\s*/, '').trim();
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const {
      resident_id, facility_id, payer_alias_id,
      facility_filter_label, payer_filter_label, date_range_label,
      opening_balance, total_charges, total_payments, total_adjustments,
      ending_balance, ledger_rows, statement_number
    } = await req.json();

    if (!resident_id) {
      return Response.json({ error: 'Missing resident_id' }, { status: 400 });
    }

    // Fetch resident and facility
    const fetchPromises = [base44.asServiceRole.entities.Resident.filter({ id: resident_id })];
    if (facility_id) fetchPromises.push(base44.asServiceRole.entities.Facility.filter({ id: facility_id }));
    const [residents, facilities] = await Promise.all(fetchPromises);

    const resident = residents?.[0];
    const facility = facilities?.[0] || null;

    if (!resident) {
      return Response.json({ error: 'Resident not found' }, { status: 404 });
    }

    // Fetch payer alias if specified
    let payerLabel = 'All Payers';
    if (payer_alias_id) {
      const aliases = await base44.asServiceRole.entities.PayerAlias.filter({ id: payer_alias_id });
      if (aliases?.length > 0) {
        payerLabel = aliases[0].alias || 'All Payers';
      }
    }

    // Calculate aging from ledger rows
    const today = new Date();
    function daysOld(dateStr) {
      const date = new Date(dateStr);
      return Math.floor((today - date) / (1000 * 60 * 60 * 24));
    }

    let aging = { current: 0, days1_30: 0, days31_60: 0, days61_90: 0, days90plus: 0 };
    if (Array.isArray(ledger_rows)) {
      for (const row of ledger_rows) {
        if (row.type === 'invoice' && row.amount > 0) {
          const days = daysOld(row.date);
          if (days <= 0) aging.current += row.amount;
          else if (days <= 30) aging.days1_30 += row.amount;
          else if (days <= 60) aging.days31_60 += row.amount;
          else if (days <= 90) aging.days61_90 += row.amount;
          else aging.days90plus += row.amount;
        }
      }
    }

    // Generate PDF
    const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'letter' });
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const margin = 12;
    let yPos = margin;

    // ──────────────────────────────────────────────────────────────
    // LETTERHEAD (top-left)
    // ──────────────────────────────────────────────────────────────
    const cleanFacilityName = facility ? formatFacilityDisplayName(facility.name || '') : '';
    pdf.setFontSize(11);
    pdf.setFont(undefined, 'normal');
    if (cleanFacilityName) { pdf.text(cleanFacilityName, margin, yPos); yPos += 5; }
    pdf.setFontSize(9);
    if (facility?.address) {
      pdf.text(facility.address, margin, yPos);
      yPos += 4;
    }
    if (facility?.administrator_contact) {
      pdf.text(facility.administrator_contact, margin, yPos);
      yPos += 4;
    }
    yPos += 4;

    // ──────────────────────────────────────────────────────────────
    // CENTERED TITLE: "STATEMENT"
    // ──────────────────────────────────────────────────────────────
    pdf.setFontSize(18);
    pdf.setFont(undefined, 'bold');
    const statementTextWidth = pdf.getTextWidth('STATEMENT');
    const centerX = (pageWidth - statementTextWidth) / 2;
    pdf.text('STATEMENT', centerX, yPos);
    yPos += 10;

    // ──────────────────────────────────────────────────────────────
    // TO SECTION (left) + METADATA (right)
    // ──────────────────────────────────────────────────────────────
    pdf.setFontSize(10);
    pdf.setFont(undefined, 'normal');
    pdf.text('TO:', margin, yPos);
    yPos += 4;
    pdf.setFont(undefined, 'bold');
    pdf.text(`${resident.first_name} ${resident.last_name}`, margin, yPos);
    yPos += 4;
    pdf.setFont(undefined, 'normal');
    pdf.text(payerLabel, margin, yPos);
    yPos += 6;

    // Right-aligned metadata
    const rightMargin = pageWidth - margin;
    const metaY = yPos - 10;
    pdf.setFontSize(9);
    pdf.setFont(undefined, 'normal');
    pdf.text(`Statement #: ${statement_number || '—'}`, rightMargin, metaY, { align: 'right' });
    pdf.text(`Date: ${new Date().toLocaleDateString('en-US', { year: '2-digit', month: '2-digit', day: '2-digit' })}`, rightMargin, metaY + 4, { align: 'right' });
    const periodLabel = date_range_label ? date_range_label : 'All Dates';
    pdf.text(`Period: ${periodLabel}`, rightMargin, metaY + 8, { align: 'right' });

    yPos += 8;

    // ── FILTER CONTEXT LINES (only if filters are active) ───────────────
    const filterLines = [];
    if (facility_filter_label) filterLines.push(`Facility: ${facility_filter_label}`);
    if (payer_filter_label) filterLines.push(`Payer: ${payer_filter_label}`);
    if (date_range_label) filterLines.push(`Period: ${date_range_label}`);

    if (filterLines.length > 0) {
      pdf.setFontSize(8);
      pdf.setFont(undefined, 'italic');
      pdf.setTextColor(80, 80, 120);
      pdf.text(`Filtered by: ${filterLines.join(' • ')}`, margin, yPos);
      pdf.setTextColor(0, 0, 0);
      pdf.setFont(undefined, 'normal');
      yPos += 6;
    }

    // ──────────────────────────────────────────────────────────────
    // AGING TABLE (centered with proper structure)
    // ──────────────────────────────────────────────────────────────
    pdf.setFontSize(9);
    pdf.setFont(undefined, 'normal');
    
    // Center the aging table
    const agingTableWidth = 140;
    const agingTableStartX = (pageWidth - agingTableWidth) / 2;
    const agingTableEndX = agingTableStartX + agingTableWidth;
    const colWidth = agingTableWidth / 2;
    
    // Aging table rows
    const agingRows = [
      { label: 'Current Due', value: `$${aging.current.toFixed(2)}` },
      { label: '1–30 Days Past Due', value: `$${aging.days1_30.toFixed(2)}` },
      { label: '31–60 Days Past Due', value: `$${aging.days31_60.toFixed(2)}` },
      { label: '61–90 Days Past Due', value: `$${aging.days61_90.toFixed(2)}` },
      { label: '90+ Days Past Due', value: `$${aging.days90plus.toFixed(2)}` },
    ];
    
    // Draw aging table borders and rows
    let tableY = yPos;
    pdf.setDrawColor(80, 80, 80);
    
    // Draw header with background
    pdf.setFillColor(220, 220, 220);
    pdf.rect(agingTableStartX, tableY - 3.5, agingTableWidth, 5, 'F');
    pdf.setFont(undefined, 'bold');
    pdf.text('Category', agingTableStartX + 2, tableY);
    pdf.text('Amount', agingTableEndX - 2, tableY, { align: 'right' });
    tableY += 5;
    
    // Draw aging rows
    pdf.setFont(undefined, 'normal');
    for (const row of agingRows) {
      pdf.rect(agingTableStartX, tableY - 3.5, agingTableWidth, 4);
      pdf.text(row.label, agingTableStartX + 2, tableY);
      pdf.text(row.value, agingTableEndX - 2, tableY, { align: 'right' });
      tableY += 4;
    }
    
    // Total amount due row
    pdf.setFillColor(240, 240, 240);
    pdf.rect(agingTableStartX, tableY - 3.5, agingTableWidth, 5, 'F');
    pdf.setFont(undefined, 'bold');
    pdf.text('Amount Due', agingTableStartX + 2, tableY);
    pdf.text(`$${(ending_balance || 0).toFixed(2)}`, agingTableEndX - 2, tableY, { align: 'right' });
    
    yPos = tableY + 8;

    // ──────────────────────────────────────────────────────────────
    // LEDGER TABLE — CANONICAL COLUMN LAYOUT (DO NOT MODIFY)
    // Locked 2026-04-12. Verified correct alignment on real data.
    // Payments right-aligns to colPayments+colPaymentsW-1
    // Balance right-aligns to pageWidth-margin-2 (true right edge)
    // Changing any of these values will break column alignment.
    // ──────────────────────────────────────────────────────────────
    const colDate = margin;         // 12mm
    const colDateW = 13;
    const colType = colDate + colDateW + 1;   // 26mm
    const colTypeW = 26;
    const colDesc = colType + colTypeW + 1;   // 53mm
    const colDescW = 20;
    const colRef = colDesc + colDescW + 1;    // 74mm
    const colRefW = 63;
    const colCharges = colRef + colRefW + 1;
    const colChargesW = 21;
    const colPayments = colCharges + colChargesW + 1;
    const colPaymentsW = 21;
    const colBalance = colPayments + colPaymentsW + 1; // 182mm — separator line only; text anchors to pageWidth-margin-2

    pdf.setDrawColor(80, 80, 80);
    pdf.setFillColor(30, 40, 80);
    pdf.setTextColor(255, 255, 255);
    pdf.setFontSize(9);
    pdf.setFont(undefined, 'bold');

    // Header row with borders
    const headerY = yPos;
    pdf.rect(colDate - 1, headerY - 3.5, pageWidth - 2 * margin + 2, 5, 'F');
    pdf.text('Date', colDate + 1, headerY);
    pdf.text('Type', colType + 1, headerY);
    pdf.text('Description', colDesc + 1, headerY);
    pdf.text('Reference', colRef + 1, headerY);
    pdf.text('Charges', colCharges + colChargesW - 1, headerY, { align: 'right' });
    pdf.text('Payments', colPayments + colPaymentsW - 1, headerY, { align: 'right' });
    pdf.text('Balance', pageWidth - margin - 2, headerY, { align: 'right' });
    
    // Vertical lines for columns
    pdf.line(colType - 1, headerY - 3.5, colType - 1, headerY + 1.5);
    pdf.line(colDesc - 1, headerY - 3.5, colDesc - 1, headerY + 1.5);
    pdf.line(colRef - 1, headerY - 3.5, colRef - 1, headerY + 1.5);
    pdf.line(colCharges - 1, headerY - 3.5, colCharges - 1, headerY + 1.5);
    pdf.line(colPayments - 1, headerY - 3.5, colPayments - 1, headerY + 1.5);
    pdf.line(colBalance - 1, headerY - 3.5, colBalance - 1, headerY + 1.5);
    
    yPos += 5;

    // Ledger rows with borders
    pdf.setTextColor(0, 0, 0);
    pdf.setFont(undefined, 'normal');
    pdf.setFontSize(8);

    if (Array.isArray(ledger_rows)) {
      for (const row of ledger_rows) {
        const dateStr = row.date ? new Date(row.date).toLocaleDateString('en-US', { year: '2-digit', month: '2-digit', day: '2-digit' }) : '—';
        const typeStr = row.type ? row.type.charAt(0).toUpperCase() + row.type.slice(1) : '—';
        const descStr = row.description || '—';
        const refStr = row.reference || '—';
        const chargesStr = row.type === 'invoice' ? `$${Math.abs(row.amount).toFixed(2)}` : '';
        const paymentsStr = row.type === 'payment' || row.type === 'credit_memo' || row.type === 'write_off' ? `$${Math.abs(row.amount).toFixed(2)}` : '';
        const balanceStr = `$${row.balance.toFixed(2)}`;

        // Wrap reference text to fit within colRefW
        const refLines = pdf.splitTextToSize(refStr, colRefW - 2);
        const lineHeight = 4;
        const rowHeight = Math.max(6, refLines.length * lineHeight + 2);

        if (yPos > pageHeight - 20) {
          pdf.addPage();
          yPos = margin;
        }

        // Draw row border — height grows with wrapped reference lines
        pdf.rect(colDate - 1, yPos - 4.5, pageWidth - 2 * margin + 2, rowHeight);

        // Draw column separators
        pdf.line(colType - 1, yPos - 4.5, colType - 1, yPos - 4.5 + rowHeight);
        pdf.line(colDesc - 1, yPos - 4.5, colDesc - 1, yPos - 4.5 + rowHeight);
        pdf.line(colRef - 1, yPos - 4.5, colRef - 1, yPos - 4.5 + rowHeight);
        pdf.line(colCharges - 1, yPos - 4.5, colCharges - 1, yPos - 4.5 + rowHeight);
        pdf.line(colPayments - 1, yPos - 4.5, colPayments - 1, yPos - 4.5 + rowHeight);
        pdf.line(colBalance - 1, yPos - 4.5, colBalance - 1, yPos - 4.5 + rowHeight);

        // Text in each column — non-ref columns align to top of row
        pdf.text(dateStr, colDate + 1, yPos);
        pdf.text(typeStr, colType + 1, yPos);
        pdf.text(descStr, colDesc + 1, yPos);
        // Reference wraps — print each line
        refLines.forEach((line, i) => {
          pdf.text(line, colRef + 1, yPos + i * lineHeight);
        });
        pdf.text(chargesStr, colCharges + colChargesW - 1, yPos, { align: 'right' });
        pdf.text(paymentsStr, colPayments + colPaymentsW - 1, yPos, { align: 'right' });
        pdf.text(balanceStr, pageWidth - margin - 2, yPos, { align: 'right' });

        yPos += rowHeight;
      }
    }

    // ──────────────────────────────────────────────────────────────
    // FOOTER
    // ──────────────────────────────────────────────────────────────
    yPos = pageHeight - 10;
    pdf.setFontSize(8);
    pdf.setFont(undefined, 'normal');
    pdf.text('For questions please email: bookkeeping.department02@gmail.com', margin, yPos);

    const pdfBase64 = pdf.output('datauristring').split(',')[1];

    return Response.json({
      success: true,
      pdf_base64: pdfBase64,
      resident_name: `${resident.first_name} ${resident.last_name}`,
      facility_name: cleanFacilityName,
      statement_number,
    });

  } catch (error) {
    console.error('[generateStatementDocument] error:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});