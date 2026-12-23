import { jsPDF } from "jspdf";
import { buildCopyBContent } from "@/lib/form1099Filing";

// ── 1099 Copy B (recipient copy) PDF ────────────────────────────────────────
// Same browser-side jsPDF approach as payoutStatementPdf.js. Display only: no
// fetching, no writes. Every word and figure comes from buildCopyBContent()
// (src/lib/form1099Filing.js), so the rules are tested without a PDF.
//
// It is labelled "Copy B - For Recipient" and says plainly that it is not the
// official IRS Copy A. The recipient TIN is printed with the last four digits
// only (the IRS allows a truncated TIN on recipient statements). The payer's
// EIN is printed in full.

const PAGE_W = 612;
const MARGIN = 40;
const DARK = [28, 33, 40];
const GREY = [100, 106, 115];
const LINE = [150, 156, 165];

function box(doc, x, y, w, h, label, lines, { big = false } = {}) {
  doc.setDrawColor(...LINE);
  doc.setLineWidth(0.6);
  doc.rect(x, y, w, h);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7);
  doc.setTextColor(...GREY);
  doc.text(label, x + 5, y + 10);
  doc.setTextColor(...DARK);
  doc.setFont("helvetica", big ? "bold" : "normal");
  doc.setFontSize(big ? 13 : 10);
  let ty = y + (big ? 28 : 24);
  for (const line of lines) {
    const wrapped = doc.splitTextToSize(String(line), w - 10);
    for (const wl of wrapped) {
      doc.text(wl, x + 5, ty);
      ty += big ? 15 : 12;
    }
  }
}

/** Draw one Copy B on the current page of `doc`, starting at `top`. */
function drawCopyB(doc, content, top) {
  const left = MARGIN;
  const width = PAGE_W - MARGIN * 2;
  const half = width / 2;

  doc.setTextColor(...DARK);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(15);
  doc.text(`${content.title}  (${content.year})`, left, top);
  doc.setFontSize(11);
  doc.text(content.copyLabel, PAGE_W - MARGIN, top, { align: "right" });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(...GREY);
  doc.text(`Tax year ${content.year}`, left, top + 13);

  let y = top + 24;
  box(doc, left, y, half, 92, "PAYER'S name, street address, city, state, ZIP code, and telephone no.", content.payerLines);
  box(doc, left + half, y, half, 46, "1 " + content.boxLabel, [`$${content.amount}`], { big: true });
  box(doc, left + half, y + 46, half, 46, "4 Federal income tax withheld", [`$${content.withheld}`]);
  y += 92;
  box(doc, left, y, half / 2, 40, "PAYER'S TIN", [content.payerTin]);
  box(doc, left + half / 2, y, half / 2, 40, "RECIPIENT'S TIN", [content.recipientTin || "not on file"]);
  box(doc, left + half, y, half, 40, "Account number (see instructions)", [""]);
  y += 40;
  box(doc, left, y, width, 64, "RECIPIENT'S name, street address, city, state, and ZIP code", content.recipientLines);
  y += 64;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(...GREY);
  const notice = doc.splitTextToSize(content.notice, width);
  doc.text(notice, left, y + 12);
  const disc = doc.splitTextToSize(content.disclaimer, width);
  doc.text(disc, left, y + 12 + notice.length * 9 + 4);
  return y + 12 + (notice.length + disc.length) * 9 + 4;
}

/** One recipient's Copy B. */
export function renderCopyBPdf({ company, recipient, year }) {
  const doc = new jsPDF({ unit: "pt", format: "letter" });
  drawCopyB(doc, buildCopyBContent({ company, recipient, year }), MARGIN + 14);
  return doc;
}

/** Every recipient of one company, one Copy B per page. */
export function renderCompanyCopyBPdf({ company, recipients, year }) {
  const doc = new jsPDF({ unit: "pt", format: "letter" });
  recipients.forEach((recipient, i) => {
    if (i > 0) doc.addPage();
    drawCopyB(doc, buildCopyBContent({ company, recipient, year }), MARGIN + 14);
  });
  return doc;
}

export function copyBFileName({ company, recipient, year }) {
  const clean = (s) => String(s || "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const who = recipient ? clean(recipient.recipient_legal_name || recipient.recipient_name) : "all-recipients";
  return `${clean(company.payer_name || company.llc_id)}_1099_${year}_CopyB_${who}.pdf`;
}
