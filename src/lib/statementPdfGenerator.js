import { jsPDF } from "jspdf";
import { format, parseISO } from "date-fns";

// ---------------------------------------------------------------------------
// Resident Account Statement PDF.
//
// Renders the customer-facing statement from a pre-built view model
// (buildAccountStatement in src/lib/statementDisplay.js): a set of home SECTIONS
// (one per facility), each with its own billing entity, Charges table, Payments
// table, and Outstanding-by-Month — plus a single combined Balance Due. Display
// only — no fetching, no DB writes, no balance recomputation. Each home's
// letterhead / "make checks payable to" is that home's billing entity (an
// umbrella home — room_and_board / bed_lease — renders from "Sacramento Senior
// Care").
// ---------------------------------------------------------------------------

// Palette (matches the approved reference design).
const NAVY = [31, 58, 82];        // #1f3a52
const TEAL = [44, 110, 106];      // #2c6e6a
const ROW_ALT = [238, 242, 244];  // #eef2f4
const GREY = [107, 114, 128];     // #6b7280
const RED = [176, 42, 42];        // #b02a2a
const AMBER = [183, 121, 31];     // #b7791f
const LINE = [208, 215, 221];     // #d0d7dd
const RETURNED_BG = [251, 238, 238]; // #fbeeee
const BAND_BG = [235, 240, 243];  // section band
const WHITE = [255, 255, 255];
const DARK = [31, 41, 55];        // slate-800 body text

const PURPLE = [91, 74, 139];     // #5b4a8b credits & write-offs

const STATUS_COLOR = { Paid: TEAL, Partial: AMBER, Open: GREY, "Written off": PURPLE };

const ORG_NAME = "Sacramento Senior Care";
const ORG_TAGLINE = "Residential Care for the Elderly";
const BILLING_EMAIL = "billing@sacseniorcarecrm.com";

// Page geometry (points).
const MARGIN = 36;             // 0.5 in
const PAGE_W = 612;            // US Letter
const PAGE_H = 792;
const RIGHT = PAGE_W - MARGIN;  // 576
const CONTENT_W = PAGE_W - 2 * MARGIN; // 540
const ROW_H = 15;
const BOTTOM_LIMIT = PAGE_H - 54;

const usd = (n) =>
  "$" + Math.abs(Number(n || 0)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function fmtShort(str, fb = "—") {
  if (!str) return fb;
  try {
    const d = parseISO(String(str));
    return isNaN(d.getTime()) ? fb : format(d, "MM/dd/yyyy");
  } catch {
    return fb;
  }
}

function resolveStatementDate(statementDate) {
  if (statementDate instanceof Date) return statementDate;
  if (typeof statementDate === "string") {
    try {
      const d = parseISO(statementDate);
      if (!isNaN(d.getTime())) return d;
    } catch { /* fall through */ }
  }
  return new Date();
}

// Best-effort Bill To address from the resident record — resident schemas vary,
// so we probe a few common field names and simply omit any line we can't build.
function deriveBillTo(resident, billTo) {
  const name =
    billTo?.name ||
    (resident ? `${resident.first_name || ""} ${resident.last_name || ""}`.trim() : "") ||
    resident?.full_name ||
    "Resident";
  if (Array.isArray(billTo?.addressLines)) {
    return { name, addressLines: billTo.addressLines.filter(Boolean) };
  }
  const line1 = resident?.mailing_address || resident?.address || resident?.street_address || "";
  const cityStateZip = [
    resident?.city,
    [resident?.state, resident?.zip || resident?.zip_code || resident?.postal_code].filter(Boolean).join(" "),
  ]
    .filter(Boolean)
    .join(", ");
  return { name, addressLines: [line1, cityStateZip].filter((l) => l && String(l).trim()) };
}

// Draw text shrunk (down to minSize) then ellipsised to never exceed maxWidth —
// keeps long invoice numbers ("LLC0003-INV-2026-0032") from colliding with the
// next column.
function fittedText(doc, text, x, y, maxWidth, baseSize, minSize = 7) {
  let str = String(text ?? "");
  let size = baseSize;
  doc.setFontSize(size);
  while (doc.getTextWidth(str) > maxWidth && size > minSize) {
    size -= 0.5;
    doc.setFontSize(size);
  }
  while (str.length > 1 && doc.getTextWidth(str) > maxWidth) {
    str = str.slice(0, -2) + "…";
  }
  doc.text(str, x, y);
  doc.setFontSize(baseSize);
}

function rightLabelValue(doc, label, value, y, size, valueColor = DARK) {
  doc.setFontSize(size);
  doc.setFont("helvetica", "bold");
  doc.setTextColor(...valueColor);
  const vw = doc.getTextWidth(value);
  doc.text(value, RIGHT, y, { align: "right" });
  doc.setFont("helvetica", "normal");
  doc.setTextColor(...GREY);
  doc.text(label, RIGHT - vw - 4, y, { align: "right" });
}

// Column geometry (Invoice widened; Description pushed right to avoid overlap).
const C = { date: MARGIN + 6, inv: 116, invW: 128, desc: 250, status: 432, amt: RIGHT - 6 };
const P = { date: MARGIN + 6, ref: 116, applied: 250, amt: RIGHT - 6 };

export function generateStatementPdf({ resident, billTo, statementDate, statement } = {}) {
  const view = statement || {};
  const sections = view.sections || [];
  const totals = view.totals || {};
  const totalCharges = Number(totals.totalCharges || 0);
  const totalPaymentsApplied = Number(totals.totalPaymentsApplied || 0);
  const totalCredits = Number(totals.totalCredits || 0);
  const totalWriteOffs = Number(totals.totalWriteOffs || 0);
  const balanceDue = Number(totals.balanceDue || 0);
  const multiHome = sections.length > 1;

  const stmtDate = resolveStatementDate(statementDate);
  const stmtDateLong = format(stmtDate, "MMMM d, yyyy");
  const bill = deriveBillTo(resident, billTo);

  // Top letterhead: the resident's HOME display name (never the LLC). A single
  // home's display name, or the shared payable name across homes.
  const letterheadName = view.letterhead?.name || sections[0]?.displayName || ORG_NAME;
  const letterheadAddr = view.letterhead?.address || sections[0]?.homeAddress || "";
  const subtitle = letterheadName === ORG_NAME ? ORG_TAGLINE : letterheadAddr;
  const accountLabels = [...new Set(sections.map((s) => s.accountLabel).filter(Boolean))];
  const topAccount = accountLabels.length === 1 ? accountLabels[0] : "Board and Care";

  const doc = new jsPDF({ orientation: "portrait", unit: "pt", format: "letter" });

  // ── HEADER ──────────────────────────────────────────────────────────────────
  doc.setFont("helvetica", "bold");
  doc.setFontSize(18);
  doc.setTextColor(...NAVY);
  doc.text(letterheadName, MARGIN, 54);
  if (subtitle) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(...GREY);
    doc.text(subtitle, MARGIN, 66);
  }
  doc.setFont("helvetica", "bold");
  doc.setFontSize(13);
  doc.setTextColor(...TEAL);
  doc.text("RESIDENT ACCOUNT STATEMENT", RIGHT, 50, { align: "right" });
  rightLabelValue(doc, "Statement Date: ", stmtDateLong, 65, 9);
  rightLabelValue(doc, "Account: ", topAccount, 78, 9);

  doc.setDrawColor(...NAVY);
  doc.setLineWidth(2);
  doc.line(MARGIN, 90, RIGHT, 90);

  // ── BILL TO / AMOUNT DUE ──────────────────────────────────────────────────────
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  doc.setTextColor(...GREY);
  doc.text("BILL TO", MARGIN, 110);
  doc.text("AMOUNT DUE", RIGHT, 110, { align: "right" });

  doc.setFont("helvetica", "bold");
  doc.setFontSize(10.5);
  doc.setTextColor(...DARK);
  doc.text(bill.name, MARGIN, 125);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9.5);
  let addrY = 138;
  for (const ln of bill.addressLines) {
    doc.text(String(ln), MARGIN, addrY);
    addrY += 12;
  }

  doc.setFont("helvetica", "bold");
  doc.setFontSize(18);
  doc.setTextColor(...RED);
  doc.text(usd(balanceDue), RIGHT, 132, { align: "right" });

  let y = Math.max(addrY + 8, 160);

  const newPageIfNeeded = (need) => {
    if (y + need > BOTTOM_LIMIT) {
      doc.addPage();
      y = MARGIN + 8;
    }
  };

  const chargesHeader = () => {
    doc.setFillColor(...NAVY);
    doc.rect(MARGIN, y, CONTENT_W, ROW_H, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.setTextColor(...WHITE);
    const ty = y + 10;
    doc.text("Date", C.date, ty);
    doc.text("Invoice", C.inv, ty);
    doc.text("Description", C.desc, ty);
    doc.text("Status", C.status, ty);
    doc.text("Amount", C.amt, ty, { align: "right" });
    y += ROW_H;
  };

  const paymentsHeader = () => {
    doc.setFillColor(...TEAL);
    doc.rect(MARGIN, y, CONTENT_W, ROW_H, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.setTextColor(...WHITE);
    const ty = y + 10;
    doc.text("Date", P.date, ty);
    doc.text("Reference", P.ref, ty);
    doc.text("Applied To", P.applied, ty);
    doc.text("Amount", P.amt, ty, { align: "right" });
    y += ROW_H;
  };

  const drawChargesTable = (section) => {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.setTextColor(...NAVY);
    newPageIfNeeded(ROW_H * 2 + 24);
    doc.text("Charges", MARGIN, y);
    y += 6;
    chargesHeader();
    section.charges.forEach((row, i) => {
      if (y + ROW_H > BOTTOM_LIMIT) { doc.addPage(); y = MARGIN + 8; chargesHeader(); }
      if (i % 2 === 1) { doc.setFillColor(...ROW_ALT); doc.rect(MARGIN, y, CONTENT_W, ROW_H, "F"); }
      const ty = y + 10;
      doc.setFont("helvetica", "normal");
      doc.setFontSize(9);
      doc.setTextColor(...DARK);
      doc.text(fmtShort(row.date), C.date, ty);
      fittedText(doc, row.number || "—", C.inv, ty, C.invW, 9);
      doc.text(String(row.description || "—"), C.desc, ty);
      doc.setFont("helvetica", "bold");
      doc.setTextColor(...(STATUS_COLOR[row.status] || GREY));
      doc.text(String(row.status || ""), C.status, ty);
      doc.setFont("helvetica", "normal");
      doc.setTextColor(...DARK);
      doc.text(usd(row.amount), C.amt, ty, { align: "right" });
      y += ROW_H;
    });
    doc.setDrawColor(...NAVY);
    doc.setLineWidth(0.8);
    doc.line(360, y, RIGHT, y);
    y += 13;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9.5);
    doc.setTextColor(...DARK);
    doc.text("Total Charges", 470, y, { align: "right" });
    doc.text(usd(section.subtotal.totalCharges), C.amt, y, { align: "right" });
    y += 16;
  };

  const drawPaymentsTable = (section) => {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.setTextColor(...NAVY);
    newPageIfNeeded(ROW_H * 2 + 24);
    doc.text("Payments Received", MARGIN, y);
    y += 6;
    paymentsHeader();
    if (section.payments.length === 0) {
      doc.setFont("helvetica", "italic");
      doc.setFontSize(9);
      doc.setTextColor(...GREY);
      doc.text("No payments received.", P.date, y + 10);
      y += ROW_H;
    }
    section.payments.forEach((row, i) => {
      if (y + ROW_H > BOTTOM_LIMIT) { doc.addPage(); y = MARGIN + 8; paymentsHeader(); }
      const ty = y + 10;
      if (row.returned) {
        doc.setFillColor(...RETURNED_BG);
        doc.rect(MARGIN, y, CONTENT_W, ROW_H, "F");
        doc.setFont("helvetica", "italic");
        doc.setFontSize(9);
        doc.setTextColor(...RED);
        doc.text(fmtShort(row.date), P.date, ty);
        doc.text(String(row.reference || "—"), P.ref, ty);
        doc.text(`${row.appliedTo} — Returned unpaid ${fmtShort(row.returnedDate)}`, P.applied, ty);
        doc.text(`(–${usd(row.amount).replace(/^\$/, "")})`, P.amt, ty, { align: "right" });
      } else {
        if (i % 2 === 1) { doc.setFillColor(...ROW_ALT); doc.rect(MARGIN, y, CONTENT_W, ROW_H, "F"); }
        doc.setFont("helvetica", "normal");
        doc.setFontSize(9);
        doc.setTextColor(...DARK);
        doc.text(fmtShort(row.date), P.date, ty);
        doc.text(String(row.reference || "—"), P.ref, ty);
        doc.text(String(row.appliedTo || "—"), P.applied, ty);
        doc.text(usd(row.amount), P.amt, ty, { align: "right" });
      }
      y += ROW_H;
    });
    doc.setDrawColor(...TEAL);
    doc.setLineWidth(0.8);
    doc.line(360, y, RIGHT, y);
    y += 13;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9.5);
    doc.setTextColor(...DARK);
    doc.text("Total Payments Applied", 470, y, { align: "right" });
    doc.text(usd(section.subtotal.totalPaymentsApplied), P.amt, y, { align: "right" });
    y += 18;
  };

  // Credits & Write-offs table — drawn only when the home has any. A written-off
  // part of an invoice is not owed, so it is listed and taken off the balance.
  const adjustmentsHeader = () => {
    doc.setFillColor(...PURPLE);
    doc.rect(MARGIN, y, CONTENT_W, ROW_H, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.setTextColor(...WHITE);
    const ty = y + 10;
    doc.text("Invoice", P.date, ty);
    doc.text("Type", P.ref, ty);
    doc.text("Applied To", P.applied, ty);
    doc.text("Amount", P.amt, ty, { align: "right" });
    y += ROW_H;
  };

  const drawAdjustmentsTable = (section) => {
    const rows = section.adjustments || [];
    if (rows.length === 0) return;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.setTextColor(...NAVY);
    newPageIfNeeded(ROW_H * 2 + 24);
    doc.text("Credits & Write-offs", MARGIN, y);
    y += 6;
    adjustmentsHeader();
    rows.forEach((row, i) => {
      if (y + ROW_H > BOTTOM_LIMIT) { doc.addPage(); y = MARGIN + 8; adjustmentsHeader(); }
      if (i % 2 === 1) { doc.setFillColor(...ROW_ALT); doc.rect(MARGIN, y, CONTENT_W, ROW_H, "F"); }
      const ty = y + 10;
      doc.setFont("helvetica", "normal");
      doc.setFontSize(9);
      doc.setTextColor(...DARK);
      fittedText(doc, row.number || "—", P.date, ty, P.ref - P.date - 6, 9);
      doc.text(String(row.label || ""), P.ref, ty);
      doc.text(String(row.appliedTo || "—"), P.applied, ty);
      doc.text(usd(row.amount), P.amt, ty, { align: "right" });
      y += ROW_H;
    });
    doc.setDrawColor(...PURPLE);
    doc.setLineWidth(0.8);
    doc.line(360, y, RIGHT, y);
    y += 13;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9.5);
    doc.setTextColor(...DARK);
    doc.text("Total Credits & Write-offs", 470, y, { align: "right" });
    doc.text(usd(section.subtotal.totalAdjustments), P.amt, y, { align: "right" });
    y += 18;
  };

  // Outstanding-by-Month block anchored at (x, top); returns the y it ended at.
  const drawOutstanding = (rows, x, top, widthRight) => {
    let oy = top;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    doc.setTextColor(...GREY);
    doc.text("OUTSTANDING BY MONTH", x, oy);
    oy += 15;
    if (rows.length === 0) {
      doc.setFont("helvetica", "normal");
      doc.setFontSize(9);
      doc.setTextColor(...GREY);
      doc.text("Nothing outstanding.", x, oy);
      return oy + 6;
    }
    for (const row of rows) {
      doc.setFont("helvetica", "normal");
      doc.setFontSize(9);
      doc.setTextColor(...DARK);
      doc.text(String(row.label || row.month), x, oy);
      if (row.note) {
        const w = doc.getTextWidth(String(row.label || row.month));
        doc.setFontSize(7.5);
        doc.setTextColor(...GREY);
        doc.text(`(${row.note})`, x + w + 5, oy);
      }
      doc.setFont("helvetica", "normal");
      doc.setFontSize(9);
      doc.setTextColor(...DARK);
      doc.text(usd(row.balance), widthRight, oy, { align: "right" });
      doc.setDrawColor(...LINE);
      doc.setLineWidth(0.5);
      doc.line(x, oy + 4, widthRight, oy + 4);
      oy += 17;
    }
    return oy;
  };

  // Balance Summary block anchored at (x, top); returns the y it ended at.
  const drawBalanceSummary = (top) => {
    const sX = 320;
    const labelX = sX + 10;
    let sy = top;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9.5);
    doc.setTextColor(...DARK);
    doc.text("Total Charges", labelX, sy);
    doc.text(usd(totalCharges), RIGHT, sy, { align: "right" });
    doc.setDrawColor(...LINE);
    doc.setLineWidth(0.5);
    doc.line(sX, sy + 7, RIGHT, sy + 7);
    sy += 22;
    doc.text("Total Payments Applied", labelX, sy);
    doc.text(`– ${usd(totalPaymentsApplied)}`, RIGHT, sy, { align: "right" });
    doc.line(sX, sy + 7, RIGHT, sy + 7);
    if (totalCredits > 0) {
      sy += 22;
      doc.text("Credits", labelX, sy);
      doc.text(`– ${usd(totalCredits)}`, RIGHT, sy, { align: "right" });
      doc.line(sX, sy + 7, RIGHT, sy + 7);
    }
    if (totalWriteOffs > 0) {
      sy += 22;
      doc.text("Write-offs", labelX, sy);
      doc.text(`– ${usd(totalWriteOffs)}`, RIGHT, sy, { align: "right" });
      doc.line(sX, sy + 7, RIGHT, sy + 7);
    }
    sy += 18;
    doc.setFillColor(...RED);
    doc.rect(sX, sy, RIGHT - sX, 26, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.setTextColor(...WHITE);
    doc.text("Balance Due", labelX, sy + 17);
    doc.text(usd(balanceDue), RIGHT - 6, sy + 17, { align: "right" });
    return sy + 26;
  };

  // ── SECTIONS ──────────────────────────────────────────────────────────────────
  sections.forEach((section) => {
    // Home band — shown for a named home, or whenever there is more than one
    // home (so each is labelled). A single umbrella home (no home name) matches
    // the classic single-entity reference and shows no band.
    const bandLabel = section.homeName || (multiHome ? section.displayName : "");
    if (bandLabel) {
      newPageIfNeeded(ROW_H * 3);
      doc.setFillColor(...BAND_BG);
      doc.rect(MARGIN, y, CONTENT_W, 18, "F");
      doc.setFont("helvetica", "bold");
      doc.setFontSize(10.5);
      doc.setTextColor(...NAVY);
      doc.text(bandLabel, MARGIN + 6, y + 12);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(8);
      doc.setTextColor(...GREY);
      doc.text(section.accountLabel, RIGHT - 6, y + 12, { align: "right" });
      y += 26;
    }

    drawChargesTable(section);
    drawPaymentsTable(section);
    drawAdjustmentsTable(section);

    if (multiHome) {
      // Per-home Outstanding-by-Month + a home-balance line.
      newPageIfNeeded(60);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(9.5);
      doc.setTextColor(...DARK);
      doc.text("Home Balance", 470, y, { align: "right" });
      doc.text(usd(section.subtotal.balance), C.amt, y, { align: "right" });
      y += 16;
      y = drawOutstanding(section.outstanding, MARGIN, y, MARGIN + 300) + 8;
    }
  });

  // ── BOTTOM ─────────────────────────────────────────────────────────────────────
  if (multiHome) {
    newPageIfNeeded(134);
    drawBalanceSummary(y);
    y += 134;
  } else {
    const section = sections[0] || { outstanding: [] };
    newPageIfNeeded(164);
    const top = y;
    const oEnd = drawOutstanding(section.outstanding, MARGIN, top + 4, MARGIN + 250);
    const sEnd = drawBalanceSummary(top + 8);
    y = Math.max(oEnd, sEnd);
  }

  // ── FOOTER ────────────────────────────────────────────────────────────────────
  const payees = [...new Set(sections.map((s) => s.payableName).filter(Boolean))];
  const payableLine = payees.length === 1
    ? `Please make checks payable to ${payees[0]}. Billing questions: ${BILLING_EMAIL}`
    : `Please make checks payable to the billing entity shown in each home section. Billing questions: ${BILLING_EMAIL}`;

  const arrears = [];
  for (const section of sections) {
    for (const c of section.charges) {
      if (c.arrears) arrears.push(`The ${c.description} charge was billed on ${fmtShort(c.date)}.`);
    }
  }
  const clearance =
    (arrears.length ? arrears.join(" ") + " " : "") +
    "Recently received payments are shown as applied and are subject to bank clearance.";

  newPageIfNeeded(60);
  const footerTop = Math.max(y + 20, BOTTOM_LIMIT - 42);
  doc.setDrawColor(...LINE);
  doc.setLineWidth(0.5);
  doc.line(MARGIN, footerTop, RIGHT, footerTop);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(...GREY);
  let fy = footerTop + 14;
  for (const ln of doc.splitTextToSize(payableLine, CONTENT_W)) { doc.text(ln, MARGIN, fy); fy += 11; }
  for (const ln of doc.splitTextToSize(clearance, CONTENT_W)) { doc.text(ln, MARGIN, fy); fy += 11; }
  doc.text(`Reflects account activity through ${stmtDateLong}.`, MARGIN, fy);

  return doc;
}

/**
 * Trigger PDF download
 */
export function downloadStatement(pdf, resident) {
  const filename = `Statement_${resident?.last_name || "Resident"}_${format(
    new Date(),
    "yyyy-MM-dd",
  )}.pdf`;
  pdf.save(filename);
}
