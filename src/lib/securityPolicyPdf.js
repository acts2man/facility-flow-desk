import { jsPDF } from "jspdf";
import { ORGANIZATION_NAME, formatPolicyDate, policyFileName, toPdfText } from "@/lib/securityPolicies";

// ── Security policy PDF ─────────────────────────────────────────────────────
// One policy (or one older version of it) on letter paper. Same jsPDF approach
// as the schedule and payout-statement PDFs; no new package. Display only — no
// fetching, no writes.
//
// Header: policy title, "Sacramento Senior Care", effective date, version, owner.
// Body: plain text exactly as written — line breaks, blank lines, indentation
// and numbered lines are kept. Long lines wrap; a wrapped line is indented to
// sit under its own text when it starts with "1." / "a)" / "-" style numbering.

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN = 54;
const BOTTOM = PAGE_H - 54;
const BODY_SIZE = 10.5;
const LEADING = 14;
const GREY = [100, 106, 115];
const DARK = [28, 33, 40];
const RULE = [210, 214, 220];

/** Width of the leading "12.", "a)", "-" or "•" marker plus its space, or 0. */
function hangingIndent(doc, line) {
  const m = /^(\s*(?:\d+(?:\.\d+)*[.)]|[A-Za-z][.)]|[-*•])\s+)/.exec(line);
  return m ? doc.getTextWidth(m[1]) : 0;
}

/**
 * @param {{ title: string, body: string, effectiveDate?: string|null, version: number,
 *           ownerName?: string|null, note?: string|null }} p
 * `note` is printed under the header on an older version ("Older version — replaced").
 * @returns {jsPDF}
 */
export function renderSecurityPolicyPdf(p) {
  const doc = new jsPDF({ unit: "pt", format: "letter" });
  const left = MARGIN;
  const width = PAGE_W - MARGIN * 2;
  let y = MARGIN;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(18);
  doc.setTextColor(...DARK);
  const titleLines = doc.splitTextToSize(toPdfText(p.title), width);
  titleLines.forEach((l) => { doc.text(l, left, y + 14); y += 22; });

  doc.setFont("helvetica", "normal");
  doc.setFontSize(11);
  doc.setTextColor(...GREY);
  doc.text(ORGANIZATION_NAME, left, y + 6);
  y += 22;

  const facts = [
    ["Effective date", formatPolicyDate(p.effectiveDate)],
    ["Version", String(p.version)],
    ["Owner", toPdfText(p.ownerName || "Not set")],
  ];
  doc.setFontSize(10);
  facts.forEach(([k, v]) => {
    doc.setFont("helvetica", "bold"); doc.setTextColor(...GREY); doc.text(`${k}:`, left, y);
    doc.setFont("helvetica", "normal"); doc.setTextColor(...DARK); doc.text(v, left + 82, y);
    y += 14;
  });
  if (p.note) {
    doc.setFont("helvetica", "italic"); doc.setTextColor(...GREY);
    doc.splitTextToSize(toPdfText(p.note), width).forEach((l) => { doc.text(l, left, y); y += 13; });
  }
  y += 4;
  doc.setDrawColor(...RULE);
  doc.line(left, y, PAGE_W - MARGIN, y);
  y += 20;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(BODY_SIZE);
  doc.setTextColor(...DARK);
  const newPage = () => { doc.addPage(); y = MARGIN; doc.setFont("helvetica", "normal"); doc.setFontSize(BODY_SIZE); doc.setTextColor(...DARK); };

  toPdfText(p.body).split("\n").forEach((line) => {
    if (line.trim() === "") { y += LEADING; if (y > BOTTOM) newPage(); return; }
    const hang = hangingIndent(doc, line);
    const first = doc.splitTextToSize(line, width);
    // splitTextToSize wraps at the full width; re-wrap the continuation lines at the hanging width.
    const lines = [first[0]];
    if (first.length > 1 && hang > 0) {
      const rest = line.slice(first[0].length).replace(/^\s+/, "");
      doc.splitTextToSize(rest, width - hang).forEach((l) => lines.push(l));
    } else {
      first.slice(1).forEach((l) => lines.push(l));
    }
    lines.forEach((l, i) => {
      if (y > BOTTOM) newPage();
      doc.text(l, left + (i > 0 && hang > 0 ? hang : 0), y);
      y += LEADING;
    });
  });

  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setFont("helvetica", "normal"); doc.setFontSize(8.5); doc.setTextColor(...GREY);
    doc.text(`${toPdfText(p.title)}  ·  Version ${p.version}`, left, PAGE_H - 28);
    doc.text(`Page ${i} of ${pages}`, PAGE_W - MARGIN, PAGE_H - 28, { align: "right" });
  }
  return doc;
}

/** Build the PDF and hand it to the browser as a download. */
export function downloadSecurityPolicyPdf(p) {
  renderSecurityPolicyPdf(p).save(policyFileName(p.title, p.version));
}
