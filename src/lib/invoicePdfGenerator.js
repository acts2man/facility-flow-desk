import { jsPDF } from "jspdf";

/**
 * Client-side invoice PDF generator.
 *
 * Pure function: takes already-fetched data and returns a base64-encoded PDF
 * string (no network, no fetching here). Ported faithfully from the canonical
 * Base44 generateInvoiceDocument layout (Deno → browser): data is passed in,
 * and the only dependency is jsPDF — same style as statementPdfGenerator.js.
 */

// Strip the UI-only "#NN " home-number prefix; PDFs/external docs use clean names.
function formatFacilityDisplayName(raw) {
  return (raw || "").replace(/^#\d+\s*/, "").trim();
}

// For "make checks payable to": strip the "#NN " prefix AND any trailing roman
// numerals (e.g. "Maple House II" → "Maple House").
function cleanNameForPayable(raw) {
  return (raw || "")
    .replace(/^#\d+\s*/, "")
    .replace(/\s+[IVXLCDM]+$/i, "")
    .trim();
}

const money = (n) => `$${Number(n || 0).toFixed(2)}`;

export function buildInvoicePdfBase64({ invoice, facility, billingEntity, resident, lineItems, payerAlias }) {
  const facilityName = facility?.name || "";
  const facilityAddress = facility?.address || "";
  const facilityContact = facility?.administrator_contact || "";
  const billingEntityDisplayName = billingEntity?.display_name || "";
  const cleanDisplayFacilityName = formatFacilityDisplayName(facilityName);
  const residentName = resident
    ? `${resident.first_name || ""} ${resident.last_name || ""}`.trim() || "Resident"
    : "Resident";
  const isILS = payerAlias?.canonical === "ils";

  const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "letter" });
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const margin = 15;

  // Table columns
  const col1 = margin;                    // Description (left)
  const col2 = pageWidth - margin - 60;   // Days
  const col3 = pageWidth - margin - 38;   // Rate
  const col4 = pageWidth - margin;        // Amount (right-aligned)
  const descMaxWidth = col2 - col1 - 6;

  const NAVY = [0, 51, 102];
  const GREY = [110, 110, 110];
  const LIGHT_GREY = [150, 150, 150];

  let yPos = margin;

  // ── Letterhead ────────────────────────────────────────────────────────────
  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(20);
  pdf.setTextColor(...NAVY);
  pdf.text(cleanDisplayFacilityName || "Invoice", margin, yPos + 4);
  yPos += 10;

  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(10);
  pdf.setTextColor(...GREY);
  if (facilityAddress) {
    pdf.text(facilityAddress, margin, yPos);
    yPos += 5;
  }
  if (facilityContact) {
    pdf.text(`Contact: ${facilityContact}`, margin, yPos);
    yPos += 5;
  }

  // Divider
  yPos += 2;
  pdf.setDrawColor(...NAVY);
  pdf.setLineWidth(0.4);
  pdf.line(margin, yPos, pageWidth - margin, yPos);
  yPos += 8;

  // ── Title + invoice meta ──────────────────────────────────────────────────
  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(16);
  pdf.setTextColor(0, 0, 0);
  pdf.text("INVOICE", margin, yPos);

  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(10);
  pdf.setTextColor(...GREY);
  const metaX = pageWidth - margin;
  pdf.text(`Invoice #: ${invoice.number || ""}`, metaX, yPos - 4, { align: "right" });
  pdf.text(`Date: ${invoice.date || ""}`, metaX, yPos, { align: "right" });
  pdf.text(`Due Date: ${invoice.due_date || ""}`, metaX, yPos + 4, { align: "right" });
  yPos += 12;

  // ── Bill To ───────────────────────────────────────────────────────────────
  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(11);
  pdf.setTextColor(...NAVY);
  pdf.text("BILL TO:", margin, yPos);
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(10);
  pdf.setTextColor(0, 0, 0);
  pdf.text(invoice.delivery_email || "Email not provided", margin, yPos + 5);
  yPos += 13;

  // ── Resident ──────────────────────────────────────────────────────────────
  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(11);
  pdf.setTextColor(...NAVY);
  pdf.text("RESIDENT:", margin, yPos);
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(10);
  pdf.setTextColor(0, 0, 0);
  pdf.text(residentName, margin, yPos + 5);
  yPos += 14;

  // ── Reason / notes (transfer & discharge final invoices) ──────────────────
  // Renders the STORED invoice.notes verbatim (e.g. "Resident relocated to
  // Golden Heritage Senior Care IV on 06/18/2026"). The backend already strips
  // the "#NN " home-number prefix from this text, so we print it as-is — never
  // pull facility.name raw here (that would reintroduce the home number).
  if (invoice.notes && String(invoice.notes).trim()) {
    pdf.setFont("helvetica", "italic");
    pdf.setFontSize(9);
    pdf.setTextColor(...GREY);
    const noteLines = pdf.splitTextToSize(String(invoice.notes).trim(), pageWidth - margin * 2);
    pdf.text(noteLines, margin, yPos);
    yPos += noteLines.length * 4.5 + 4;
    pdf.setTextColor(0, 0, 0);
    pdf.setFont("helvetica", "normal");
  }

  // ── ILS billing block ─────────────────────────────────────────────────────
  if (isILS) {
    const boxX = margin;
    const boxW = pageWidth - margin * 2;
    const boxH = 28;
    pdf.setFillColor(225, 235, 248);
    pdf.rect(boxX, yPos, boxW, boxH, "F");
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(10);
    pdf.setTextColor(...NAVY);
    pdf.text("ILS BILLING INFORMATION", boxX + 4, yPos + 6);
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(9);
    pdf.setTextColor(0, 0, 0);
    pdf.text("Service Code: H2022", boxX + 4, yPos + 12);
    pdf.text("Modifier: U5", boxX + 4, yPos + 17);
    pdf.text("Place of Service: 13", boxX + 70, yPos + 12);
    pdf.text("DX Code: R69", boxX + 70, yPos + 17);
    pdf.setFontSize(8);
    pdf.setTextColor(...GREY);
    pdf.text("Submission deadline: within 90 days of date of service", boxX + 4, yPos + 23);
    yPos += boxH + 8;
  }

  // ── Line items table ──────────────────────────────────────────────────────
  const headerH = 8;
  pdf.setFillColor(...NAVY);
  pdf.rect(margin, yPos, pageWidth - margin * 2, headerH, "F");
  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(9);
  pdf.setTextColor(255, 255, 255);
  const headerY = yPos + 5.5;
  pdf.text("Description", col1 + 2, headerY);
  pdf.text("Days", col2, headerY);
  pdf.text("Rate", col3, headerY);
  pdf.text("Amount", col4, headerY, { align: "right" });
  yPos += headerH;

  pdf.setTextColor(0, 0, 0);
  (lineItems || []).forEach((item, idx) => {
    // Page break if near the bottom
    if (yPos > pageHeight - 40) {
      pdf.addPage();
      yPos = margin;
    }

    const amount = item.amount != null
      ? Number(item.amount)
      : (item.quantity || 1) * (item.unit_price || 0);

    const rawDesc = item.description || "";
    const parts = rawDesc.split(" | ");
    const mainLabel = formatFacilityDisplayName(parts[0] || "");
    const periodDetail = parts.slice(1).join(" | ");

    const wrapped = pdf.splitTextToSize(mainLabel, descMaxWidth);
    const wrappedPeriod = periodDetail ? pdf.splitTextToSize(periodDetail, descMaxWidth) : [];
    const rowH = Math.max(8, wrapped.length * 4.5 + wrappedPeriod.length * 4 + 3);

    // Alternating shading on even rows
    if (idx % 2 === 0) {
      pdf.setFillColor(244, 247, 250);
      pdf.rect(margin, yPos, pageWidth - margin * 2, rowH, "F");
    }

    const textY = yPos + 5;
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(9);
    pdf.setTextColor(0, 0, 0);
    pdf.text(wrapped, col1 + 2, textY);

    if (periodDetail) {
      pdf.setFontSize(8);
      pdf.setTextColor(...LIGHT_GREY);
      pdf.text(wrappedPeriod, col1 + 2, textY + wrapped.length * 4.5);
      pdf.setTextColor(0, 0, 0);
      pdf.setFontSize(9);
    }

    pdf.text(String(item.quantity || 1), col2, textY);
    pdf.text(money(item.unit_price), col3, textY);
    pdf.text(money(amount), col4, textY, { align: "right" });

    yPos += rowH;
  });

  // ── Totals ────────────────────────────────────────────────────────────────
  yPos += 2;
  pdf.setDrawColor(...NAVY);
  pdf.setLineWidth(0.3);
  pdf.line(pageWidth - margin - 70, yPos, pageWidth - margin, yPos);
  yPos += 6;

  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(10);
  pdf.setTextColor(0, 0, 0);
  pdf.text("Subtotal:", pageWidth - margin - 70, yPos);
  pdf.text(money(invoice.subtotal), pageWidth - margin, yPos, { align: "right" });
  yPos += 6;

  if (invoice.tax) {
    pdf.text("Tax:", pageWidth - margin - 70, yPos);
    pdf.text(money(invoice.tax), pageWidth - margin, yPos, { align: "right" });
    yPos += 6;
  }

  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(11);
  pdf.setTextColor(...NAVY);
  pdf.text("TOTAL DUE:", pageWidth - margin - 70, yPos);
  pdf.text(money(invoice.total), pageWidth - margin, yPos, { align: "right" });
  yPos += 12;

  // ── Make checks payable to ────────────────────────────────────────────────
  const payableTo = billingEntityDisplayName || cleanNameForPayable(facilityName);
  if (payableTo) {
    if (yPos > pageHeight - 30) {
      pdf.addPage();
      yPos = margin;
    }
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(10);
    pdf.setTextColor(...GREY);
    pdf.text("Make checks payable to:", margin, yPos);
    pdf.setFont("helvetica", "bold");
    pdf.setTextColor(0, 0, 0);
    pdf.text(payableTo, margin, yPos + 5);
  }

  // ── Footer ────────────────────────────────────────────────────────────────
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(8);
  pdf.setTextColor(...GREY);
  pdf.text("Thank you for your business.", margin, pageHeight - 15);
  pdf.text(`Generated ${new Date().toLocaleString()}`, pageWidth - margin, pageHeight - 15, { align: "right" });

  return pdf.output("datauristring").split(",")[1];
}
