import { jsPDF } from "jspdf";
import { formatFacilityDisplayName, cleanNameForPayable } from "@/lib/facilityNames";

/**
 * Client-side invoice PDF generator.
 *
 * Pure function: takes already-fetched data and returns a base64-encoded PDF
 * string (no network, no fetching here). Ported faithfully from the canonical
 * Base44 generateInvoiceDocument layout (Deno → browser): data is passed in,
 * and the only dependency is jsPDF — same style as statementPdfGenerator.js.
 *
 * Home-name helpers (formatFacilityDisplayName / cleanNameForPayable) are shared
 * with the resident statement via src/lib/facilityNames.js.
 */

const money = (n) => `$${Number(n || 0).toFixed(2)}`;

// Bed-lease billing entity (LLC-0013) mailing address, if one is recorded on the
// BillingEntity record. BillingEntity is primarily an invoice display-name entity,
// so an address may not exist — in that case return "" and the caller omits the
// line entirely (never falling back to the physical home's street).
function billingEntityMailingAddress(be) {
  if (!be) return "";
  const single = be.mailing_address || be.remit_address || be.address;
  if (single) return String(single).trim();
  const cityState = [be.address_city, be.address_state].filter(Boolean).join(", ");
  return [be.address_street, cityState, be.address_zip].filter(Boolean).join(" ").trim();
}

/**
 * `arrears` is the "WHAT IS OWED" block exactly as buildArrearsBlock() in
 * supabase/functions/_shared/invoiceArrears.ts returns it (the same function the
 * emailed PDF and the invoice email use). This file only DRAWS it; it never
 * decides what is past due or what is asked for. null/undefined = no block, and
 * the PDF lays out exactly as before.
 */
export function buildInvoicePdfBase64({ invoice, facility, billingEntity, resident, lineItems, payerAlias, llc = null, arrears = null }) {
  const facilityName = facility?.name || "";
  const facilityAddress = facility?.address || "";
  const facilityContact = facility?.administrator_contact || "";
  const billingEntityDisplayName = billingEntity?.display_name || "";
  const cleanDisplayFacilityName = formatFacilityDisplayName(facilityName);

  // Umbrella billing-identity masking covers TWO facility types, detected via
  // facility_type from the facility record (the clean detector) — never inferred
  // from the facility name. Both bill under the Sacramento Senior Care umbrella,
  // so the letterhead/FROM/remit show the umbrella, not the physical home; the
  // physical home still appears on the line-item description so it stays
  // identifiable on the detail line. Mirrors the deployed render-invoice-pdf edge
  // function (v25) so the in-app preview and the emailed PDF are identical:
  //   • bed_lease      → "Sacramento Senior Care — Bed Lease"
  //   • room_and_board → plain "Sacramento Senior Care" (no suffix)
  const facType = facility?.facility_type || "";
  const isBedLease = facType === "bed_lease";
  const isRoomAndBoard = facType === "room_and_board";
  const isUmbrella = isBedLease || isRoomAndBoard;
  const umbrellaDisplay = isBedLease
    ? "Sacramento Senior Care — Bed Lease"
    : isRoomAndBoard
      ? "Sacramento Senior Care"
      : "";
  const headerName = isUmbrella
    ? umbrellaDisplay
    : (cleanDisplayFacilityName || "Invoice");
  // For umbrella homes, suppress the physical home's street address. Use the
  // billing entity's mailing address only if one exists; otherwise omit the line
  // entirely (never fall back to the physical home's street).
  const headerAddress = isUmbrella
    ? billingEntityMailingAddress(billingEntity)
    : facilityAddress;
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
  pdf.text(headerName, margin, yPos + 4);
  yPos += 10;

  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(10);
  pdf.setTextColor(...GREY);
  if (headerAddress) {
    pdf.text(headerAddress, margin, yPos);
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
    const rowH = Math.max(8, wrapped.length * 4.5 + (periodDetail ? 4 : 0) + 3);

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
      pdf.text(periodDetail, col1 + 2, textY + wrapped.length * 4.5);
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

  // ── What is owed (past-due section) ───────────────────────────────────────
  // Presentation only, mirroring the emailed PDF (render-invoice-pdf): it adds
  // no line item and leaves the totals above untouched. Drawn only when the
  // shared arrears loader found older unpaid invoices for this resident/payer.
  if (arrears) {
    const right = pageWidth - margin;
    const bottom = pageHeight - 22;
    const ensure = (h) => {
      if (yPos + h > bottom) {
        pdf.addPage();
        yPos = margin;
      }
    };

    ensure(14 + (arrears.rows?.length || 0) * 5.5 + (arrears.totalRow ? 8 : 0));
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(8);
    pdf.setTextColor(...GREY);
    pdf.text(arrears.heading || "WHAT IS OWED", margin, yPos);
    yPos += 2;
    pdf.setDrawColor(...LIGHT_GREY);
    pdf.setLineWidth(0.2);
    pdf.line(margin, yPos, right, yPos);
    yPos += 5;

    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(9);
    pdf.setTextColor(0, 0, 0);
    for (const r of arrears.rows || []) {
      pdf.text(String(r.label), margin, yPos);
      pdf.text(r.amount == null ? "—" : money(r.amount), right, yPos, { align: "right" });
      yPos += 5.5;
    }
    if (arrears.totalRow) {
      pdf.setDrawColor(...LIGHT_GREY);
      pdf.line(right - 90, yPos - 3.5, right, yPos - 3.5);
      yPos += 1;
      pdf.setFont("helvetica", "bold");
      pdf.setFontSize(11);
      pdf.setTextColor(...NAVY);
      pdf.text(String(arrears.totalRow.label), margin, yPos);
      pdf.text(arrears.totalRow.amount == null ? "—" : money(arrears.totalRow.amount), right, yPos, { align: "right" });
      yPos += 7;
    }

    if (arrears.note) {
      pdf.setFont("helvetica", "normal");
      pdf.setFontSize(8.5);
      pdf.setTextColor(...GREY);
      for (const line of pdf.splitTextToSize(String(arrears.note), pageWidth - margin * 2)) {
        ensure(4.5);
        pdf.text(line, margin, yPos);
        yPos += 4;
      }
    }

    yPos += 2;
    ensure(10);
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(8);
    pdf.setTextColor(...GREY);
    pdf.text("PAST DUE INVOICES", margin, yPos);
    yPos += 5;
    for (const pd of arrears.invoices || []) {
      ensure(5);
      pdf.setFont("helvetica", "normal");
      pdf.setFontSize(9);
      pdf.setTextColor(0, 0, 0);
      pdf.text(String(pd.number), margin, yPos);
      pdf.setFontSize(8.5);
      pdf.setTextColor(...GREY);
      pdf.text(String(pd.period), margin + 50, yPos);
      pdf.setFontSize(9);
      pdf.setTextColor(0, 0, 0);
      pdf.text(money(pd.balance), right, yPos, { align: "right" });
      yPos += 4.5;
    }
    yPos += 6;
  }

  // ── Remit payment to ──────────────────────────────────────────────────────
  // Payee name + mailing address for check payments, mirroring the deployed
  // render-invoice-pdf edge function so the in-app preview and the emailed PDF
  // agree. The address comes from llc.remit_to_address and NEVER
  // llc.principal_address (that is the licensee/legal address, a private
  // residence for several LLCs).
  //
  // Payee falls back to the existing remit name, which mirrors the edge
  // function's remitName: room_and_board is the hard literal "Sacramento Senior
  // Care"; bed_lease keeps the billing-entity display name; everything else is
  // the physical home's clean payable name.
  const payableTo = isRoomAndBoard
    ? "Sacramento Senior Care"
    : (billingEntityDisplayName || cleanNameForPayable(facilityName));
  const remitPayee = llc?.remit_to_name?.trim() || payableTo;
  // Umbrella masking is preserved on the fallback: for bed_lease/room_and_board
  // the address is the billing entity's mailing address (or nothing at all) —
  // never the physical home's street.
  const remitAddress = llc?.remit_to_address?.trim()
    || (isUmbrella ? billingEntityMailingAddress(billingEntity) : facilityAddress);
  const remitNote = llc?.remit_instructions?.trim() || "";

  if (remitPayee || remitAddress || remitNote) {
    const blockH = 5
      + (remitPayee ? 5 : 0)
      + (remitAddress ? 5 : 0)
      + (remitNote ? 5 : 0);
    if (yPos + blockH > pageHeight - 22) {
      pdf.addPage();
      yPos = margin;
    }
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(8);
    pdf.setTextColor(...GREY);
    pdf.text("REMIT PAYMENT TO", margin, yPos);
    yPos += 5;
    if (remitPayee) {
      pdf.setFont("helvetica", "bold");
      pdf.setFontSize(10);
      pdf.setTextColor(0, 0, 0);
      pdf.text(remitPayee, margin, yPos);
      yPos += 5;
    }
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(9);
    pdf.setTextColor(...GREY);
    if (remitAddress) {
      pdf.text(remitAddress, margin, yPos);
      yPos += 5;
    }
    if (remitNote) {
      pdf.text(remitNote, margin, yPos);
      yPos += 5;
    }
  }

  // ── Footer ────────────────────────────────────────────────────────────────
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(8);
  pdf.setTextColor(...GREY);
  pdf.text("Thank you for your business.", margin, pageHeight - 15);
  pdf.text(`Generated ${new Date().toLocaleString()}`, pageWidth - margin, pageHeight - 15, { align: "right" });

  return pdf.output("datauristring").split(",")[1];
}
