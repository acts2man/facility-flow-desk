import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { fillYear, NO_TEMPLATE_MESSAGE, NO_EIN_MESSAGE } from "@/lib/payoutStatementTemplates";

// ── 1099 Payout Statement PDF ───────────────────────────────────────────────
// Renders ONE company's statement (from buildPayoutStatements) with that
// company's template. Same jsPDF + jspdf-autotable approach as the resident
// statement and schedule PDFs. Display only — no fetching, no writes.
//
// The template changes the look and the words, never the facts: every
// template prints the payer's legal name (and DBA when set) and EIN in full —
// never an address (owner decision 2026-10-31) — the payee, the
// engagement and services, the statement period and date, every payout row
// with all six fields, the total, the scheduled row when present (with a grey
// "Pending approval" line when pending timecards exist, and a note naming the
// date the approved timecards run through), the payout calendar and the three
// footer statements. Never printed: the parent
// organisation's name (unless it IS the payer's legal name), LLC codes, home
// numbers, the payee's SSN/TIN, bank account numbers.

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN = 34;
// Last usable baseline: the page-number line sits at PAGE_H - 16. Every
// template must fit one page for up to 15 payout rows + a scheduled row + the
// full calendar (payoutStatements.test.js renders that case on all 24).
const BOTTOM = PAGE_H - 28;
// Table row padding: tight vertical, normal horizontal.
const CELL_PAD = { top: 1.7, bottom: 1.7, left: 4, right: 4 };
const GREY = [100, 106, 115];
const DARK = [28, 33, 40];
const LIGHT_LINE = [210, 214, 220];
const WHITE = [255, 255, 255];

const usd = (n) =>
  "$" + Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// The scheduled box's rate/amount: null (mixed home rates, or a home with no
// rate) prints "—", never "$0.00".
const usdOrDash = (n) => (n == null ? "—" : usd(n));

export function fmtDate(s) {
  if (!s) return "—";
  return `${s.slice(5, 7)}/${s.slice(8, 10)}/${s.slice(0, 4)}`;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const longDate = (s) => `${MONTHS[Number(s.slice(5, 7)) - 1]} ${Number(s.slice(8, 10))}, ${s.slice(0, 4)}`;

export function statementPeriodText(model) {
  if (model.mode === "period") return `Pay period ${fmtDate(model.from)} – ${fmtDate(model.to)}`;
  if (model.mode === "ytd") return `${longDate(model.from)} – ${longDate(model.to)} (tax year ${model.taxYear}, year to date)`;
  return `${longDate(model.from)} – ${longDate(model.to)}`;
}

const periodText = (a, b) => (a && b ? `${fmtDate(a)} – ${fmtDate(b)}` : "—");

/** File name for one statement: company + payee + year. No LLC code. */
export function statementFileName(statement, person, model) {
  const clean = (s) => String(s || "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const span = model.mode === "ytd" ? `${model.taxYear}-YTD` : `${model.from}_${model.to}`;
  return `${clean(statement.payer.displayName)}_${clean(person.name)}_${span}.pdf`;
}

/**
 * @returns {jsPDF}
 */
export function renderPayoutStatementPdf({ statement, person, model }) {
  const t = statement.template;
  if (!t) throw new Error(NO_TEMPLATE_MESSAGE);
  if (!statement.payer?.ein) throw new Error(NO_EIN_MESSAGE);
  const doc = new jsPDF({ unit: "pt", format: "letter" });
  const { accent, tint } = t.color;
  const F = t.fonts;
  const S = F.scale;
  const L = t.words.labels;
  const W = t.words;
  const left = t.layout.header === "band" ? MARGIN + 18 : MARGIN;
  const right = PAGE_W - MARGIN;
  const width = right - left;

  const font = (which, style = "normal", size = S.body, color = DARK) => {
    doc.setFont(which === "h" ? F.heading : F.body, style);
    doc.setFontSize(size);
    doc.setTextColor(...color);
  };

  // ── header ────────────────────────────────────────────────────────────────
  let y = MARGIN;
  const payer = statement.payer;
  const header = t.layout.header;
  if (header === "split") {
    // Company name and statement title share one line above the rule. Neither may wrap onto the
    // rule (a second line looks crossed out), so each is shrunk to fit; only a name too long even
    // at the smallest size wraps, and then the rule moves down to make room.
    font("h", "bold", S.heading + 1, DARK);
    const titleWidth = doc.getTextWidth(W.title);
    let nameSize = S.title - 3;
    font("h", "bold", nameSize, accent);
    const nameRoom = Math.max(width * 0.5, width - titleWidth - 16);
    while (nameSize > 9 && doc.getTextWidth(payer.displayName) > nameRoom) {
      nameSize -= 0.25;
      doc.setFontSize(nameSize);
    }
    const nameLines = doc.splitTextToSize(payer.displayName, nameRoom);
    doc.text(nameLines, left, y + 14);
    const nameWidth = Math.min(Math.max(...nameLines.map((l) => doc.getTextWidth(l))), nameRoom);
    let titleSize = S.heading + 1;
    font("h", "bold", titleSize, DARK);
    while (titleSize > 7 && doc.getTextWidth(W.title) > width - nameWidth - 16) {
      titleSize -= 0.25;
      doc.setFontSize(titleSize);
    }
    doc.text(W.title, right, y + 14, { align: "right" });
    y += (nameLines.length - 1) * (nameSize + 2);
    y += 26;
    doc.setDrawColor(...accent); doc.setLineWidth(1); doc.line(left, y, right, y);
    y += 14;
  } else if (header === "centered") {
    font("h", "bold", S.title - 2, DARK);
    doc.text(payer.displayName, PAGE_W / 2, y + 14, { align: "center" });
    y += 24;
    doc.setDrawColor(...accent); doc.setLineWidth(0.6); doc.line(left + width * 0.2, y, right - width * 0.2, y);
    y += 16;
    font("h", "bold", S.heading + 2, accent);
    doc.text(W.title.toUpperCase(), PAGE_W / 2, y, { align: "center" });
    y += 16;
  } else if (header === "band") {
    font("h", "bold", S.title, accent);
    doc.text(W.title, left, y + 16);
    font("h", "normal", S.heading, DARK);
    doc.text(payer.displayName, left, y + 32);
    y += 46;
  } else if (header === "boxed") {
    doc.setFillColor(...tint); doc.setDrawColor(...accent); doc.setLineWidth(1.2);
    doc.rect(left, y, width, 52, "FD");
    font("h", "bold", S.title - 2, accent);
    doc.text(W.title, left + 14, y + 22);
    font("h", "normal", S.heading, DARK);
    doc.text(payer.displayName, left + 14, y + 40);
    y += 66;
  } else if (header === "rule") {
    doc.setFillColor(...accent); doc.rect(left, y, width, 5, "F");
    y += 24;
    font("h", "bold", S.title + 2, accent);
    doc.text(W.title, left, y);
    y += 14;
    font("h", "bold", S.small + 0.5, GREY);
    doc.text(payer.displayName.toUpperCase(), left, y, { charSpace: 0.8 });
    y += 18;
  } else {
    // bar
    doc.setFillColor(...accent); doc.rect(0, 0, PAGE_W, 62, "F");
    font("h", "bold", S.title, WHITE);
    doc.text(W.title, left, 30);
    font("h", "normal", S.heading - 1, WHITE);
    doc.text(payer.displayName, left, 48);
    y = 82;
  }

  // ── info block (every fact, every template) ───────────────────────────────
  const payerLines = [
    payer.displayName,
    `EIN: ${payer.ein}`,
  ];
  const payeeLines = [person.name, W.engagement, `Services: ${person.services}`];
  const detailLines = [
    `Statement period: ${statementPeriodText(model)}`,
    `Statement date: ${fmtDate(model.statementDate)}`,
  ];
  const info = t.layout.info;
  if (info === "table") {
    autoTable(doc, {
      startY: y,
      margin: { left, right: PAGE_W - right },
      theme: "plain",
      styles: { font: F.body, fontSize: S.body, cellPadding: 3, textColor: DARK, lineColor: LIGHT_LINE, lineWidth: 0.4 },
      columnStyles: { 0: { cellWidth: 120, fontStyle: "bold", fillColor: tint, textColor: accent } },
      body: [
        [W.sections.payer, payerLines.join("\n")],
        [W.sections.payee, payeeLines.join("\n")],
        [W.sections.details, detailLines.join("\n")],
      ],
    });
    y = doc.lastAutoTable.finalY + 14;
  } else if (info === "columns") {
    const colW = width / 3;
    const cols = [[W.sections.payer, payerLines], [W.sections.payee, payeeLines], [W.sections.details, detailLines]];
    let maxH = 0;
    cols.forEach(([head, lines], ci) => {
      const x = left + ci * colW;
      font("h", "bold", S.small + 0.5, accent);
      doc.text(head.toUpperCase(), x, y);
      font("b", "normal", S.body, DARK);
      const wrapped = doc.splitTextToSize(lines.join("\n"), colW - 12);
      doc.text(wrapped, x, y + 13);
      maxH = Math.max(maxH, 13 + wrapped.length * S.body * 1.15);
    });
    y += maxH + 10;
  } else {
    // panel: payer and payee side by side, a tinted side panel with the details
    const panelW = 168;
    const mainW = width - panelW - 14;
    const subW = (mainW - 12) / 2;
    let ly = y;
    [[W.sections.payer, payerLines], [W.sections.payee, payeeLines]].forEach(([head, lines], ci) => {
      const x = left + ci * (subW + 12);
      font("h", "bold", S.small + 0.5, accent);
      doc.text(head, x, y);
      font("b", "normal", S.body, DARK);
      const wrapped = doc.splitTextToSize(lines.join("\n"), subW);
      doc.text(wrapped, x, y + 12);
      ly = Math.max(ly, y + 12 + wrapped.length * S.body * 1.15);
    });
    font("b", "normal", S.small + 0.5, DARK);
    const dw = doc.splitTextToSize(detailLines.join("\n\n"), panelW - 20);
    const panelH = 26 + dw.length * (S.small + 0.5) * 1.25;
    const px = right - panelW;
    doc.setFillColor(...tint); doc.rect(px, y - 10, panelW, panelH, "F");
    doc.setFillColor(...accent); doc.rect(px, y - 10, 3, panelH, "F");
    font("h", "bold", S.small + 0.5, accent);
    doc.text(W.sections.details, px + 12, y + 4);
    font("b", "normal", S.small + 0.5, DARK);
    doc.text(dw, px + 12, y + 18);
    y = Math.max(ly, y - 10 + panelH) + 12;
  }

  // ── payout table ──────────────────────────────────────────────────────────
  const tableTheme = tableStyleFor(t, F, S);
  const head = [[L.payoutDate, L.issued, L.period, L.days, L.rate, L.amount]];
  const body = statement.rows.map((r) => [
    fmtDate(r.payoutDate),
    fmtDate(r.issued),
    periodText(r.periodStart, r.periodEnd),
    r.days == null ? "—" : String(Number(r.days)),
    r.rate == null ? "—" : usd(r.rate),
    usd(r.amount) + (r.taxable ? "" : " †"),
  ]);
  y = sectionHeading(doc, W.sections.payouts, left, y, t, F, S);
  autoTable(doc, {
    ...tableTheme,
    startY: y,
    margin: { left, right: PAGE_W - right, top: MARGIN },
    head,
    body,
    foot: [[{ content: L.total, colSpan: 5, styles: { halign: "right" } }, usd(statement.total)]],
    showFoot: "lastPage",
    columnStyles: { 3: { halign: "right" }, 4: { halign: "right" }, 5: { halign: "right" } },
  });
  y = doc.lastAutoTable.finalY + 6;
  if (statement.hasNonTaxable) {
    font("b", "italic", S.small, GREY);
    doc.text(`† Not reportable on Form 1099-NEC; not included in ${L.total}.`, left, y + 4);
    y += 10;
  }

  // ── scheduled row (separate, never in the total) ─────────────────────────
  if (statement.scheduled) {
    const s = statement.scheduled;
    // Reserve the whole box (heading, head row, 1–2 body rows, a 2–3 line
    // note) so it is never split off the page bottom.
    y = ensureSpace(doc, y + 6, s.pending ? 112 : 96);
    const boxTop = y;
    y = sectionHeading(doc, W.sections.scheduled, left + 8, y + 13, t, F, S);
    const body = [[fmtDate(s.payoutDate), "Scheduled", periodText(s.periodStart, s.periodEnd), String(s.days), usdOrDash(s.rate), usdOrDash(s.amount)]];
    if (s.pending) body.push(["", "Pending approval", "", String(s.pending.days), usdOrDash(s.pending.rate), usdOrDash(s.pending.amount)]);
    autoTable(doc, {
      ...tableTheme,
      startY: y,
      margin: { left: left + 8, right: PAGE_W - right + 8 },
      head,
      body,
      columnStyles: { 3: { halign: "right" }, 4: { halign: "right" }, 5: { halign: "right" } },
      // The pending line is the lesser line: italic grey.
      didParseCell: (data) => {
        if (data.section === "body" && data.row.index === 1) {
          data.cell.styles.fontStyle = "italic";
          data.cell.styles.textColor = GREY;
        }
      },
    });
    y = doc.lastAutoTable.finalY + 4;
    font("b", "italic", S.small + 0.5, DARK);
    const note = doc.splitTextToSize(
      `${W.scheduledNote} Includes approved timecards through ${fmtDate(s.approvedThrough)}. Days submitted or approved after that are not shown. Not included in ${L.total}.`,
      width - 16,
    );
    doc.text(note, left + 8, y + 7);
    y += 7 + note.length * (S.small + 0.5) * 1.15 + 3;
    doc.setDrawColor(...accent); doc.setLineWidth(0.6); doc.setLineDashPattern([3, 2], 0);
    doc.rect(left, boxTop, width, y - boxTop);
    doc.setLineDashPattern([], 0);
    y += 8;
  }

  // ── payout calendar for the tax year ──────────────────────────────────────
  y = ensureSpace(doc, y + 8, 110);
  y = sectionHeading(doc, fillYear(W.sections.calendar, model.taxYear), left, y + 2, t, F, S);
  // Three (pay date, period) pairs per row, filled column by column, so a
  // 26- or 27-date year takes 9 rows.
  const cal = model.calendar;
  const PAIRS = 3;
  const perCol = Math.ceil(cal.length / PAIRS);
  const calBody = [];
  for (let i = 0; i < perCol; i += 1) {
    const row = [];
    for (let c = 0; c < PAIRS; c += 1) {
      const e = cal[i + c * perCol];
      row.push(e ? fmtDate(e.payDate) : "", e ? periodText(e.periodStart, e.periodEnd) : "");
    }
    calBody.push(row);
  }
  const calHead = [];
  for (let c = 0; c < PAIRS; c += 1) calHead.push(L.payoutDate, L.period);
  autoTable(doc, {
    ...tableTheme,
    styles: { ...tableTheme.styles, fontSize: S.small - 0.5, cellPadding: { top: 1.2, bottom: 1.2, left: 3, right: 3 } },
    headStyles: { ...tableTheme.headStyles, fontSize: S.small - 0.5 },
    startY: y,
    margin: { left, right: PAGE_W - right, top: MARGIN },
    head: [calHead],
    body: calBody.length ? calBody : [["—", "No pay dates on file for this year.", "", "", "", ""]],
  });
  y = doc.lastAutoTable.finalY + 6;
  font("b", "normal", S.small, DARK);
  const calNote = doc.splitTextToSize(W.calendarNote, width);
  y = ensureSpace(doc, y, calNote.length * S.small * 1.2 + 6);
  doc.text(calNote, left, y + 6);
  y += calNote.length * S.small * 1.2 + 8;

  // ── footer statements ─────────────────────────────────────────────────────
  const footer = W.footer.map((s) => fillYear(s, model.taxYear));
  font("b", "normal", S.small, GREY);
  const fw = doc.splitTextToSize(footer.join(" "), width);
  y = ensureSpace(doc, y, fw.length * S.small * 1.2 + 12);
  doc.setDrawColor(...LIGHT_LINE); doc.setLineWidth(0.5); doc.line(left, y, right, y);
  doc.text(fw, left, y + 10);

  // ── page decorations: side band, page numbers ─────────────────────────────
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p += 1) {
    doc.setPage(p);
    if (header === "band") { doc.setFillColor(...accent); doc.rect(0, 0, 22, PAGE_H, "F"); }
    font("b", "normal", S.small - 0.5, GREY);
    doc.text(`${payer.displayName} · ${person.name} · ${p} / ${pages}`, right, PAGE_H - 16, { align: "right" });
  }
  return doc;
}

function sectionHeading(doc, text, x, y, t, F, S) {
  const { accent } = t.color;
  doc.setFont(F.heading, "bold");
  doc.setFontSize(S.heading);
  doc.setTextColor(...accent);
  doc.text(text, x, y);
  return y + 6;
}

function ensureSpace(doc, y, need) {
  if (y + need <= BOTTOM) return y;
  doc.addPage();
  return MARGIN + 10;
}

function tableStyleFor(t, F, S) {
  const { accent, tint } = t.color;
  const base = { font: F.body, fontSize: S.body, textColor: DARK, cellPadding: CELL_PAD };
  switch (t.layout.table) {
    case "striped":
      return {
        theme: "striped",
        styles: base,
        headStyles: { fillColor: accent, textColor: WHITE, font: F.heading, fontStyle: "bold" },
        alternateRowStyles: { fillColor: tint },
        footStyles: { fillColor: tint, textColor: accent, fontStyle: "bold" },
      };
    case "ruled":
      return {
        theme: "plain",
        styles: { ...base, lineColor: LIGHT_LINE, lineWidth: { bottom: 0.5 } },
        headStyles: { textColor: accent, font: F.heading, fontStyle: "bold", lineColor: accent, lineWidth: { bottom: 1.2 } },
        footStyles: { textColor: DARK, fontStyle: "bold", lineColor: accent, lineWidth: { top: 1.2 } },
      };
    case "grid":
      return {
        theme: "grid",
        styles: { ...base, lineColor: accent, lineWidth: 0.4 },
        headStyles: { fillColor: tint, textColor: accent, font: F.heading, fontStyle: "bold" },
        footStyles: { fillColor: WHITE, textColor: accent, fontStyle: "bold" },
      };
    default:
      // minimal: no fills, no row lines
      return {
        theme: "plain",
        styles: { ...base, cellPadding: { ...CELL_PAD, top: 1.4, bottom: 1.4 } },
        headStyles: { textColor: GREY, font: F.heading, fontStyle: "bold", fontSize: S.small },
        footStyles: { textColor: accent, fontStyle: "bold", fontSize: S.heading, lineColor: accent, lineWidth: { top: 0.8 } },
      };
  }
}
