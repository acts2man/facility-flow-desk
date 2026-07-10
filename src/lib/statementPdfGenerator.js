import { jsPDF } from "jspdf";
import { format, parseISO } from "date-fns";

// ---------------------------------------------------------------------------
// Resident Account Statement PDF.
//
// Renders the customer-facing statement from a pre-built view model
// (buildAccountStatement in src/lib/statementDisplay.js): charges, payments,
// outstanding-by-month, and totals. Display only — no fetching, no DB writes,
// no balance recomputation. The letterhead is the billing ORGANISATION
// ("Sacramento Senior Care"), never the resident's physical facility.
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
const WHITE = [255, 255, 255];
const DARK = [31, 41, 55];        // slate-800 body text

const STATUS_COLOR = { Paid: TEAL, Partial: AMBER, Open: GREY };

const ORG_NAME = "Sacramento Senior Care";
const ORG_TAGLINE = "Residential Care for the Elderly";
const BILLING_EMAIL = "billing@sacseniorcarecrm.com";

// Page geometry (points).
const MARGIN = 36;            // 0.5 in
const PAGE_W = 612;           // US Letter
const RIGHT = PAGE_W - MARGIN; // 576
const CONTENT_W = PAGE_W - 2 * MARGIN; // 540
const ROW_H = 16;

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

function sectionHeading(doc, text, y, color = NAVY) {
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.setTextColor(...color);
  doc.text(text, MARGIN, y);
}

function tableHeaderRow(doc, y, bg, cells) {
  doc.setFillColor(...bg);
  doc.rect(MARGIN, y, CONTENT_W, ROW_H, "F");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.5);
  doc.setTextColor(...WHITE);
  const ty = y + 11;
  for (const c of cells) doc.text(c.text, c.x, ty, c.align ? { align: c.align } : undefined);
  return y + ROW_H;
}

// Right-aligned "label value" where the value is bold. Returns nothing.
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

export function generateStatementPdf({
  resident,
  billTo,
  accountLabel,
  statementDate,
  statement,
} = {}) {
  const view = statement || { charges: [], payments: [], outstanding: [], totals: {} };
  const charges = view.charges || [];
  const payments = view.payments || [];
  const outstanding = view.outstanding || [];
  const totals = view.totals || {};
  const totalCharges = Number(totals.totalCharges || 0);
  const totalPaymentsApplied = Number(totals.totalPaymentsApplied || 0);
  const balanceDue = Number(totals.balanceDue || 0);

  const stmtDate = resolveStatementDate(statementDate);
  const stmtDateLong = format(stmtDate, "MMMM d, yyyy");
  const account = accountLabel || "Room & Board (Private Pay)";
  const bill = deriveBillTo(resident, billTo);

  const doc = new jsPDF({ orientation: "portrait", unit: "pt", format: "letter" });

  // ── HEADER ────────────────────────────────────────────────────────────────
  doc.setFont("helvetica", "bold");
  doc.setFontSize(18);
  doc.setTextColor(...NAVY);
  doc.text(ORG_NAME, MARGIN, 54);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.setTextColor(...GREY);
  doc.text(ORG_TAGLINE, MARGIN, 66);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(13);
  doc.setTextColor(...TEAL);
  doc.text("RESIDENT ACCOUNT STATEMENT", RIGHT, 50, { align: "right" });
  rightLabelValue(doc, "Statement Date: ", stmtDateLong, 65, 9);
  rightLabelValue(doc, "Account: ", account, 78, 9);

  // Navy rule under the header.
  doc.setDrawColor(...NAVY);
  doc.setLineWidth(2);
  doc.line(MARGIN, 90, RIGHT, 90);

  // ── BILL TO / AMOUNT DUE ────────────────────────────────────────────────────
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
  doc.setTextColor(...DARK);
  let addrY = 138;
  for (const ln of bill.addressLines) {
    doc.text(String(ln), MARGIN, addrY);
    addrY += 12;
  }

  doc.setFont("helvetica", "bold");
  doc.setFontSize(18);
  doc.setTextColor(...RED);
  doc.text(usd(balanceDue), RIGHT, 132, { align: "right" });

  let y = Math.max(addrY + 10, 165);

  // ── CHARGES ─────────────────────────────────────────────────────────────────
  sectionHeading(doc, "Charges", y);
  y += 6;
  const cDate = MARGIN + 6, cInv = 130, cDesc = 220, cStatus = 400, cAmt = RIGHT - 6;
  y = tableHeaderRow(doc, y, NAVY, [
    { text: "Date", x: cDate },
    { text: "Invoice", x: cInv },
    { text: "Description", x: cDesc },
    { text: "Status", x: cStatus },
    { text: "Amount", x: cAmt, align: "right" },
  ]);

  charges.forEach((row, i) => {
    if (i % 2 === 1) {
      doc.setFillColor(...ROW_ALT);
      doc.rect(MARGIN, y, CONTENT_W, ROW_H, "F");
    }
    const ty = y + 11;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(...DARK);
    doc.text(fmtShort(row.date), cDate, ty);
    doc.text(String(row.number || "—"), cInv, ty);
    doc.text(String(row.description || "—"), cDesc, ty);
    doc.setFont("helvetica", "bold");
    doc.setTextColor(...(STATUS_COLOR[row.status] || GREY));
    doc.text(String(row.status || ""), cStatus, ty);
    doc.setFont("helvetica", "normal");
    doc.setTextColor(...DARK);
    doc.text(usd(row.amount), cAmt, ty, { align: "right" });
    y += ROW_H;
  });

  // Total Charges (navy top border).
  doc.setDrawColor(...NAVY);
  doc.setLineWidth(0.8);
  doc.line(360, y, RIGHT, y);
  y += 14;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9.5);
  doc.setTextColor(...DARK);
  doc.text("Total Charges", 470, y, { align: "right" });
  doc.text(usd(totalCharges), cAmt, y, { align: "right" });
  y += 20;

  // ── PAYMENTS RECEIVED ────────────────────────────────────────────────────────
  sectionHeading(doc, "Payments Received", y);
  y += 6;
  const pDate = MARGIN + 6, pRef = 130, pApplied = 260, pAmt = RIGHT - 6;
  y = tableHeaderRow(doc, y, TEAL, [
    { text: "Date", x: pDate },
    { text: "Reference", x: pRef },
    { text: "Applied To", x: pApplied },
    { text: "Amount", x: pAmt, align: "right" },
  ]);

  payments.forEach((row, i) => {
    const ty = y + 11;
    if (row.returned) {
      doc.setFillColor(...RETURNED_BG);
      doc.rect(MARGIN, y, CONTENT_W, ROW_H, "F");
      doc.setFont("helvetica", "italic");
      doc.setFontSize(9);
      doc.setTextColor(...RED);
      const appliedTxt = `${row.appliedTo} — Returned unpaid ${fmtShort(row.returnedDate)}`;
      doc.text(fmtShort(row.date), pDate, ty);
      doc.text(String(row.reference || "—"), pRef, ty);
      doc.text(appliedTxt, pApplied, ty);
      doc.text(`(–${usd(row.amount).replace(/^\$/, "")})`, pAmt, ty, { align: "right" });
    } else {
      if (i % 2 === 1) {
        doc.setFillColor(...ROW_ALT);
        doc.rect(MARGIN, y, CONTENT_W, ROW_H, "F");
      }
      doc.setFont("helvetica", "normal");
      doc.setFontSize(9);
      doc.setTextColor(...DARK);
      doc.text(fmtShort(row.date), pDate, ty);
      doc.text(String(row.reference || "—"), pRef, ty);
      doc.text(String(row.appliedTo || "—"), pApplied, ty);
      doc.text(usd(row.amount), pAmt, ty, { align: "right" });
    }
    y += ROW_H;
  });

  // Total Payments Applied (teal top border).
  doc.setDrawColor(...TEAL);
  doc.setLineWidth(0.8);
  doc.line(360, y, RIGHT, y);
  y += 14;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9.5);
  doc.setTextColor(...DARK);
  doc.text("Total Payments Applied", 470, y, { align: "right" });
  doc.text(usd(totalPaymentsApplied), pAmt, y, { align: "right" });
  y += 26;

  // ── BOTTOM ROW: Outstanding by Month (left) + Balance Summary (right) ─────────
  const bottomTop = y;

  // Left — Outstanding by Month.
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  doc.setTextColor(...GREY);
  doc.text("OUTSTANDING BY MONTH", MARGIN, bottomTop);
  const obmAmtRight = MARGIN + 250;
  let oy = bottomTop + 16;
  for (const row of outstanding) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9.5);
    doc.setTextColor(...DARK);
    doc.text(String(row.month), MARGIN, oy);
    if (row.note) {
      const mw = doc.getTextWidth(String(row.month));
      doc.setFontSize(8);
      doc.setTextColor(...GREY);
      doc.text(`(${row.note})`, MARGIN + mw + 5, oy);
    }
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9.5);
    doc.setTextColor(...DARK);
    doc.text(usd(row.balance), obmAmtRight, oy, { align: "right" });
    doc.setDrawColor(...LINE);
    doc.setLineWidth(0.5);
    doc.line(MARGIN, oy + 5, obmAmtRight, oy + 5);
    oy += 20;
  }

  // Right — Balance Summary.
  const sX = 320;
  const sLabelX = sX + 10;
  let sy = bottomTop + 8;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9.5);
  doc.setTextColor(...DARK);
  doc.text("Total Charges", sLabelX, sy);
  doc.text(usd(totalCharges), RIGHT, sy, { align: "right" });
  doc.setDrawColor(...LINE);
  doc.setLineWidth(0.5);
  doc.line(sX, sy + 8, RIGHT, sy + 8);
  sy += 24;

  doc.text("Total Payments Applied", sLabelX, sy);
  doc.text(`– ${usd(totalPaymentsApplied)}`, RIGHT, sy, { align: "right" });
  doc.line(sX, sy + 8, RIGHT, sy + 8);
  sy += 20;

  // Red Balance Due bar.
  doc.setFillColor(...RED);
  doc.rect(sX, sy, RIGHT - sX, 26, "F");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(12);
  doc.setTextColor(...WHITE);
  doc.text("Balance Due", sLabelX, sy + 17);
  doc.text(usd(balanceDue), RIGHT - 6, sy + 17, { align: "right" });

  // ── FOOTER ───────────────────────────────────────────────────────────────────
  const footerTop = Math.max(oy, sy + 26) + 24;
  doc.setDrawColor(...LINE);
  doc.setLineWidth(0.5);
  doc.line(MARGIN, footerTop, RIGHT, footerTop);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(...GREY);
  let fy = footerTop + 14;
  doc.text(
    `Please make checks payable to ${ORG_NAME}. Billing questions: ${BILLING_EMAIL}`,
    MARGIN,
    fy,
  );
  fy += 12;

  // Data-driven arrears note(s), then the standard clearance sentence.
  const arrearsSentences = charges
    .filter((c) => c.arrears)
    .map((c) => `The ${c.description} charge was billed on ${fmtShort(c.date)}.`);
  const clearance =
    (arrearsSentences.length ? arrearsSentences.join(" ") + " " : "") +
    "Recently received payments are shown as applied and are subject to bank clearance.";
  for (const ln of doc.splitTextToSize(clearance, CONTENT_W)) {
    doc.text(ln, MARGIN, fy);
    fy += 11;
  }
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
