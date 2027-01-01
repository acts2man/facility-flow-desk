// Fills the official LIC 624 (public/forms/lic624.pdf, CDSS rev. 4/99) from the data built by lic624.js and returns
// the PDF bytes. The form's own fill-in fields are flattened away (they are one field per printed line and do not
// wrap), and text is drawn onto the same lines, so the page is the state's form as published. Text that does not
// fit is continued on one extra page added at the end.
import { PDFDocument, PDFName, StandardFonts, rgb } from "pdf-lib";
import {
  TYPE_BOXES, DESCRIPTION_BOXES, OBSERVED_BOXES, IMMEDIATE_BOXES, TREATMENT_BOXES, FOLLOWUP_BOXES, ACTION_BOXES,
  COMMENT_BOXES, fitIntoBoxes, wrapText,
} from "@/lib/lic624";

export const LIC624_URL = "/forms/lic624.pdf";

// PDF standard fonts cannot draw every character; swap the common ones and drop the rest.
const safe = (s) => String(s ?? "").replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, "-")
  .replace(/\u2026/g, "...").replace(/[^\x09\x0a\x0d\x20-\x7e\xa0-\xff]/g, "");

export async function fillLic624(templateBytes, data) {
  const pdf = await PDFDocument.load(templateBytes);
  // Drop the fill-in fields (no flatten: that leaves broken cross-references in some readers).
  pdf.catalog.delete(PDFName.of("AcroForm"));
  for (const pg of pdf.getPages()) pg.node.delete(PDFName.of("Annots"));
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const [p1, p2] = pdf.getPages();
  const ink = rgb(0.05, 0.1, 0.45);
  const measureAt = (s, size) => font.widthOfTextAtSize(safe(s), size);

  const text = (page, s, x, y, size = 9) => { if (s) page.drawText(safe(s), { x, y, size, font, color: ink }); };
  const oneLine = (page, s, [x, y, w, h], size = 9) => {
    let sz = size;
    const t = safe(s);
    while (sz > 5.5 && font.widthOfTextAtSize(t, sz) > w - 6) sz -= 0.5;
    if (t) page.drawText(t, { x: x + 3, y: y + (h - sz) / 2 + 1, size: sz, font, color: ink });
  };
  const tick = (page, [x, y, w, h]) => {
    page.drawLine({ start: { x: x + 2, y: y + 2 }, end: { x: x + w - 2, y: y + h - 2 }, thickness: 1.4, color: ink });
    page.drawLine({ start: { x: x + 2, y: y + h - 2 }, end: { x: x + w - 2, y: y + 2 }, thickness: 1.4, color: ink });
  };
  const section = (page, s, boxes) => {
    const fit = fitIntoBoxes(s, boxes, measureAt);
    for (const l of fit.lines) {
      const [x, y, w, h] = boxes[l.boxIndex];
      const lineH = l.perBox === 2 ? h / 2 : h;
      const base = l.perBox === 2 ? y + h - (l.slot + 1) * lineH + (lineH - l.size) / 2 + 0.5 : y + (h - l.size) / 2 + 1;
      page.drawText(safe(l.text), { x: x + 3, y: base, size: l.size, font, color: ink });
    }
    return fit.overflow;
  };

  // Page 1: home
  oneLine(p1, data.facilityName, [18, 648, 305, 15]);
  oneLine(p1, data.fileNumber, [328, 648, 139, 15]);
  text(p1, data.phoneArea, 478, 653, 8);
  oneLine(p1, data.phoneNumber, [511, 648, 87, 15], 8);
  oneLine(p1, data.street, [18, 625, 305, 15]);
  oneLine(p1, data.cityStateZip, [325, 625, 268, 15]);

  // Residents involved (four rows on the form; the rest go on the continuation page)
  const rowY = [[576, 22], [551, 22], [528, 21], [504, 21]];
  const extraResidents = [];
  (data.residents || []).forEach((r, i) => {
    if (i >= 4) { extraResidents.push(r); return; }
    const [y, h] = rowY[i];
    oneLine(p1, r.name, [18, y, 199, h]);
    oneLine(p1, r.dateOccurred, [218, y, 107, h]);
    oneLine(p1, r.age, [326, y, 47, h]);
    oneLine(p1, r.sex, [374, y, 27, h]);
    oneLine(p1, r.admitted, [403, y, 191, h]);
  });

  for (const k of data.typeKeys || []) if (TYPE_BOXES[k]) tick(p1, TYPE_BOXES[k]);

  const over = {};
  over["Describe the event or incident"] = section(p1, data.description, DESCRIPTION_BOXES);
  over["Person(s) who observed the incident/injury"] = section(p1, data.observed, OBSERVED_BOXES);
  over["Immediate action taken (including persons contacted)"] = section(p1, data.immediateAction, IMMEDIATE_BOXES);

  // Page 2
  if (data.medicalYes === true) tick(p2, [196, 749, 12, 14]);
  if (data.medicalYes === false) tick(p2, [243, 750, 14, 13]);
  over["Nature of medical treatment"] = section(p2, data.treatment, TREATMENT_BOXES);
  oneLine(p2, data.whereAdministered, [18, 658, 358, 17]);
  oneLine(p2, data.administeredBy, [381, 658, 213, 17]);
  over["Follow-up treatment"] = section(p2, data.followUp, FOLLOWUP_BOXES);
  over["Action taken or planned"] = section(p2, data.actionPlanned, ACTION_BOXES);
  over["Licensee/supervisor comments"] = section(p2, data.comments, COMMENT_BOXES);
  oneLine(p2, data.physician, [19, 203, 576, 15]);
  oneLine(p2, data.submittedBy, [182, 181, 332, 15]);
  oneLine(p2, data.submittedDate, [517, 179, 77, 16]);
  oneLine(p2, data.reviewedBy, [182, 156, 333, 15]);
  oneLine(p2, data.reviewedDate, [517, 156, 78, 15]);

  const n = data.notified || {};
  const notes = [
    ["licensing", [18, 110, 12, 13], [88, 110, 191, 17]],
    ["aps", [284, 110, 12, 13], [470, 109, 117, 17]],
    ["ombudsman", [18, 80, 12, 14], [184, 80, 96, 17]],
    ["guardian", [284, 80, 12, 14], [462, 80, 125, 17]],
    ["lawEnforcement", [19, 52, 11, 14], [131, 52, 149, 17]],
    ["placement", [284, 52, 12, 14], [398, 52, 189, 17]],
  ];
  for (const [k, box, line] of notes) {
    if (n[k]) { tick(p2, box); oneLine(p2, n[k], line, 8); }
  }

  // Continuation page: only when something did not fit or there are more than four residents.
  const extras = Object.entries(over).filter(([, v]) => v);
  if (extras.length || extraResidents.length) {
    const page = pdf.addPage([612, 792]);
    const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
    let y = 750;
    const line = (s, f = font, size = 10) => {
      for (const l of wrapText(safe(s), (t) => f.widthOfTextAtSize(t, size), 540)) {
        if (y < 50) return;
        page.drawText(l, { x: 36, y, size, font: f, color: rgb(0, 0, 0) });
        y -= size + 4;
      }
    };
    line("LIC 624 - Unusual Incident/Injury Report - continuation", bold, 12);
    line(`${data.facilityName || ""}`);
    y -= 6;
    if (extraResidents.length) {
      line("Other residents involved (name, age, sex, date of admission):", bold);
      extraResidents.forEach((r) => line(`${r.name}, ${r.age || "age not on file"}, ${r.sex || "sex not on file"}, admitted ${r.admitted || "date not on file"}`));
      y -= 6;
    }
    for (const [label, text] of extras) { line(`${label} (continued):`, bold); line(text); y -= 6; }
  }

  return pdf.save({ useObjectStreams: false });
}

export async function fetchLic624Template() {
  const res = await fetch(LIC624_URL);
  if (!res.ok) throw new Error("Could not load the LIC 624 form.");
  return new Uint8Array(await res.arrayBuffer());
}
