import { jsPDF } from "jspdf";
import { MAR_CODES, MAR_REASON_CODES, MONTH_NAMES, marBlock, marOrdered, weekSheets, greyedDates, printableMeds, isPrn, splitFrequency, lic622Rows, cleanFacilityName } from "@/lib/marPrintRules";

// Browser-side PDFs of the forms printed from a resident's MAR. They follow the paper forms (landscape letter): the SEVEN-DAY MAR
// sheet (front: the grid with the PRN medications merged in, back: legend, signatures and the reason-not-given notes), a stand-alone
// PRN log kept for reference, and the state LIC 622. These draw what marPrintRules.js hands them; no company name is printed
// anywhere, and the facility name is printed without its "#NN" prefix. Nothing here reads the network or the clock.

const W = 792;
const BLUE = [0, 0, 255];
const YELLOW = [255, 255, 0];
const GREY = [217, 217, 217];
const LIGHT = [235, 235, 235];
const FLAG = [255, 235, 190];
const HINT = [150, 150, 150];

function newDoc() {
  return new jsPDF({ orientation: "landscape", unit: "pt", format: "letter" });
}
function lines(doc, text, width) {
  return text ? doc.splitTextToSize(String(text), width) : [];
}

// ---------- Seven-day MAR ----------
const X0 = 29;
const MED_W = 150;
const TIME_W = 40;
const DAY_W = 77;
const GRID_X = X0 + MED_W + TIME_W;
const RIGHT = GRID_X + DAY_W * 7;
const GRID_TOP = 118;
const GRID_BOTTOM = 570;
// signature / initial header cells that close the grid and head the back page: [label, offset from GRID_X - 2, width]
const SIG_CELLS = [["Signature", 0, 210], ["Initial", 210, 55], ["Signature", 265, 210], ["Initial", 475, 55]];
const PRN_SLOTS = 3;
const PRN_SLOT_H = 27;

function marHeader(doc, { residentName, allergies, month, year, dates }) {
  doc.setDrawColor(0); doc.setLineWidth(0.5);
  doc.rect(X0, 54, RIGHT - X0, GRID_TOP - 54);
  doc.setFont("times", "bold"); doc.setFontSize(17); doc.setTextColor(...BLUE);
  doc.text("Medication Administration Record (MAR)", W / 2, 76, { align: "center" });
  doc.setTextColor(0);
  doc.setFillColor(...YELLOW);
  doc.rect(190, 82, RIGHT - 190, 12, "F");
  doc.setFont("times", "normal"); doc.setFontSize(9);
  doc.text(`Name: ${residentName || ""}`, 192, 91);
  doc.text(`Month: ${MONTH_NAMES[month - 1] || ""}`, 440, 91);
  doc.text(`Year: ${year}`, 650, 91);
  const allergyText = lines(doc, `Allergies: ${allergies || ""}`, RIGHT - 192);
  doc.text(allergyText.slice(0, 2), 192, 105);
  doc.rect(X0, GRID_TOP, MED_W, 30);
  doc.setFont("times", "bold"); doc.setFontSize(11);
  doc.text("Medication", X0 + MED_W / 2, GRID_TOP + 19, { align: "center" });
  doc.rect(X0 + MED_W, GRID_TOP, TIME_W, 30);
  doc.setFont("times", "normal"); doc.setFontSize(7);
  doc.text("Time", X0 + MED_W + 6, GRID_TOP + 10);
  dates.forEach((d, i) => {
    const x = GRID_X + i * DAY_W;
    doc.rect(x, GRID_TOP, DAY_W, 30);
    doc.setFontSize(8); doc.setFont("times", "bold");
    doc.text(d.label, x + DAY_W / 2, GRID_TOP + 12, { align: "center" });
    doc.setFont("times", "normal");
    doc.text(d.short, x + DAY_W / 2, GRID_TOP + 24, { align: "center" });
  });
}

function blockHeights(doc, block, prn) {
  doc.setFontSize(8);
  const extra = prn && block.indication ? [`Reason: ${block.indication}`] : [];
  const instrLines = lines(doc, `Instruction: ${[block.instruction, ...extra].filter(Boolean).join(". ")}`, MED_W - 6);
  if (prn) {
    const left = 14 + 13 + instrLines.length * 8.5 + 6;
    return { instrLines, rows: [Math.max(left, PRN_SLOTS * PRN_SLOT_H + 13)], total: Math.max(left, PRN_SLOTS * PRN_SLOT_H + 13) };
  }
  const instrH = Math.max(30, instrLines.length * 8.5 + 4);
  const rows = [14, 13, instrH, 13];
  for (let i = 0; i < Math.max(0, block.times.length - rows.length); i += 1) rows.push(13);
  return { instrLines, rows, total: rows.reduce((a, b) => a + b, 0) };
}

function leftText(doc, y, block, instrLines) {
  doc.setFontSize(8.5); doc.setFont("times", "bold");
  doc.setFillColor(...YELLOW);
  const nameW = Math.min(MED_W - 4, doc.getTextWidth(`Name: ${block.name}`) + 3);
  doc.rect(X0 + 2, y + 2, nameW, 10, "F");
  doc.text(`Name: ${block.name}`.slice(0, 42), X0 + 3, y + 10);
  doc.setFont("times", "normal"); doc.setFontSize(8);
  doc.text(`Dose: ${block.dose}`.slice(0, 46), X0 + 3, y + 24);
  doc.text(instrLines, X0 + 3, y + 36);
}

function drawBlock(doc, y, block, grey, dates) {
  const { instrLines, rows, total } = blockHeights(doc, block, false);
  let yy = y;
  rows.forEach((h, i) => {
    doc.setFillColor(...(block.flagged ? FLAG : [255, 255, 255]));
    doc.rect(X0, yy, MED_W, h, block.flagged ? "FD" : "S");
    doc.rect(X0 + MED_W, yy, TIME_W, h);
    dates.forEach((d, c) => {
      const x = GRID_X + c * DAY_W;
      if (grey.has(d.iso)) { doc.setFillColor(...GREY); doc.rect(x, yy, DAY_W, h, "FD"); } else doc.rect(x, yy, DAY_W, h);
    });
    if (block.times[i]) { doc.setFontSize(6.5); doc.text(block.times[i], X0 + MED_W + 2, yy + 9); }
    yy += h;
  });
  leftText(doc, y, block, instrLines);
  return total;
}

/** A PRN medication: room for several doses a day (time, dose, reason, result, initials) and a "not requested or needed" box. */
function drawPrnBlock(doc, y, block, grey, dates) {
  const { instrLines, total } = blockHeights(doc, block, true);
  doc.setFillColor(...(block.flagged ? FLAG : [255, 255, 255]));
  doc.rect(X0, y, MED_W, total, block.flagged ? "FD" : "S");
  doc.rect(X0 + MED_W, y, TIME_W, total);
  doc.setFontSize(7); doc.setFont("times", "bold"); doc.text("PRN", X0 + MED_W + TIME_W / 2, y + 12, { align: "center" });
  doc.setFont("times", "normal");
  dates.forEach((d, c) => {
    const x = GRID_X + c * DAY_W;
    if (grey.has(d.iso)) { doc.setFillColor(...GREY); doc.rect(x, y, DAY_W, total, "FD"); return; }
    doc.rect(x, y, DAY_W, total);
    for (let sl = 0; sl < PRN_SLOTS; sl += 1) {
      const sy = y + sl * PRN_SLOT_H;
      doc.rect(x, sy, DAY_W, PRN_SLOT_H);
      doc.setFontSize(5.4); doc.setTextColor(...HINT);
      doc.text("Time:            Init:", x + 2, sy + 6.5);
      doc.text("Dose:", x + 2, sy + 12.8);
      doc.text("Reason:", x + 2, sy + 19);
      doc.text("Result:  Helped / No", x + 2, sy + 25);
      doc.setTextColor(0);
    }
    const by = y + PRN_SLOTS * PRN_SLOT_H;
    doc.rect(x + 2, by + 3, 6, 6);
    doc.setFontSize(5.2); doc.setTextColor(...HINT);
    doc.text("Not requested / not needed", x + 10, by + 8);
    doc.setTextColor(0);
  });
  const nm = { ...block, instruction: [block.instruction, block.indication ? `Reason: ${block.indication}` : ""].filter(Boolean).join(". ") };
  doc.setFont("times", "normal"); doc.setFontSize(8);
  leftText(doc, y, nm, lines(doc, `Instruction: ${nm.instruction}`, MED_W - 6));
  return total;
}

function marBack(doc) {
  const sigX = GRID_X - 2;
  doc.setDrawColor(0); doc.setLineWidth(0.5); doc.setTextColor(0);
  const top = 40;
  // legend (left) beside the signature / initial table (right): four rows of 15
  SIG_CELLS.forEach(([t, o, w]) => { doc.setFillColor(...GREY); doc.rect(sigX + o, top, w, 11, "FD"); doc.setFont("helvetica", "bold"); doc.setFontSize(6); doc.text(t, sigX + o + w / 2, top + 8, { align: "center" }); });
  doc.rect(X0, top, sigX - X0, 11 + 4 * 15);
  doc.setFont("times", "bold"); doc.setFontSize(8);
  MAR_CODES.forEach(([code, label], i) => doc.text(`${code}- ${label}`, X0 + (sigX - X0) / 2, top + 11 + i * 15 + 10, { align: "center" }));
  for (let r = 0; r < 4; r += 1) SIG_CELLS.forEach(([, o, w]) => doc.rect(sigX + o, top + 11 + r * 15, w, 15));
  // signature block
  const sy = top + 84;
  doc.setFont("helvetica", "normal"); doc.setFontSize(9);
  doc.rect(X0, sy, 140, 14); doc.text("SIGNATURE", X0 + 4, sy + 10);
  doc.setFontSize(9.5);
  doc.text("Name: ______________________________________________________________________", 190, sy + 11);
  for (let i = 0; i < 3; i += 1) for (let c = 0; c < 3; c += 1) { const x = X0 + c * 235; doc.rect(x, sy + 14 + i * 14, 180, 14); doc.rect(x + 180, sy + 14 + i * 14, 45, 14); }
  doc.setFontSize(9);
  doc.text(["Record medication administration notes below.  For medication not administered, use the codes in the box at the left,", "including appropriate dates, comments, and explanations."], X0, sy + 14 + 42 + 14);
  const by = 232;
  doc.rect(X0 + 4, by, 120, 188);
  doc.setFontSize(8);
  doc.text(["REASON MEDICATION", "NOT ADMINISTERED"], X0 + 8, by + 12);
  doc.setFontSize(7.8);
  let ty = by + 36;
  MAR_REASON_CODES.forEach((c) => { const l = doc.splitTextToSize(c, 108); doc.text(l, X0 + 8, ty); ty += l.length * 9; });
  ty += 6;
  doc.text(doc.splitTextToSize("Time, date, and initial each explanation.", 108), X0 + 8, ty); ty += 20;
  doc.text(doc.splitTextToSize("Sign and initial at the bottom of the form.", 108), X0 + 8, ty);
  doc.rect(X0 + 140, by, RIGHT - X0 - 140, 320);
  doc.setFont("helvetica", "bold"); doc.setFontSize(9);
  doc.text("COMMENTS - REASON MEDICATION NOT GIVEN", X0 + 140 + (RIGHT - X0 - 140) / 2, by + 14, { align: "center" });
  doc.setFont("times", "normal");
}

/**
 * Seven-day MAR sheets for one month (front and back each), PRN medications merged in after the scheduled ones. Medications that do
 * not fit one page continue on a further page of the same week. `fromIso` = print only the sheets from a change onward.
 */
export function buildMarPdf({ residentName, allergies, month, year, meds, fromIso = "" }) {
  const doc = newDoc();
  const items = marOrdered(meds).map((m) => ({ med: m, block: { ...marBlock(m), indication: isPrn(m) ? m.prn_indication || "" : "" }, prn: isPrn(m) }));
  const list = items.length ? items : [null];
  const sheets = weekSheets(year, month, { fromIso });
  let first = true;
  sheets.forEach(({ dates }) => {
    let i = 0;
    while (i < list.length) {
      if (!first) doc.addPage();
      first = false;
      marHeader(doc, { residentName, allergies, month, year, dates });
      let y = GRID_TOP + 30;
      doc.setLineWidth(0.5);
      let placed = 0;
      while (i < list.length) {
        const item = list[i];
        if (!item) { // no medications: print the empty form
          for (let b = 0; b < 5; b += 1) y += drawBlock(doc, y, { name: "", dose: "", instruction: "", times: [], flagged: false }, new Set(), dates);
          i = list.length; break;
        }
        const need = blockHeights(doc, item.block, item.prn).total;
        if (y + need > GRID_BOTTOM - 14 && placed > 0) break;
        const grey = greyedDates(item.med, dates);
        y += item.prn ? drawPrnBlock(doc, y, item.block, grey, dates) : drawBlock(doc, y, item.block, grey, dates);
        placed += 1; i += 1;
      }
      doc.setFillColor(...GREY); doc.setFont("helvetica", "bold"); doc.setFontSize(6);
      const sy = GRID_BOTTOM - 12;
      doc.setTextColor(0);
      SIG_CELLS.forEach(([t, o, w]) => { const x = GRID_X - 2 + o; doc.setFillColor(...GREY); doc.rect(x, sy, w, 11, "FD"); doc.text(t, x + w / 2, sy + 8, { align: "center" }); });
      doc.setFont("times", "normal");
      doc.addPage(); marBack(doc);
    }
  });
  return doc;
}

// ---------- PRN log ----------
/** PRN MEDICATION log, one page. Prefilled: resident name, doctor, and the resident's PRN medications in Remarks. */
export function buildPrnLogPdf({ residentName, doctorName, doctorPhone, meds }) {
  const doc = newDoc();
  doc.setFont("times", "normal"); doc.setTextColor(0); doc.setDrawColor(0); doc.setLineWidth(0.7);
  doc.setFontSize(13); doc.text("P R N   MEDICATION", 396, 80, { align: "center" });
  const cols = [72, 146, 212, 396, 504, 612, 720];
  const heads = ["Date", "Time", "Medication", "Reason", "Results", "Caregiver Initial"];
  doc.setFontSize(9.5);
  heads.forEach((h, i) => { doc.rect(cols[i], 106, cols[i + 1] - cols[i], 26); doc.text(h, cols[i] + 5, 123); });
  for (let r = 0; r < 12; r += 1) for (let c = 0; c < 6; c += 1) doc.rect(cols[c], 132 + r * 25, cols[c + 1] - cols[c], 25);
  doc.setFontSize(9);
  doc.text(`Resident's Name: ${residentName || "______________________________________"}`, 72, 450);
  const prn = printableMeds(meds).filter(isPrn).map((m) => `${m.medication_name}${m.prn_indication ? ` (${m.prn_indication})` : ""}`);
  const remarks = doc.splitTextToSize(`Remarks: ${prn.join("; ")}`, 320);
  if (prn.length) doc.text(remarks.slice(0, 4), 72, 466); else doc.text("Remarks:_____________________", 72, 466);
  doc.text("Call Doctor /Advice Nurse before dispensing PRN", 418, 450);
  doc.text(`Doctor's Name/Advice Nurse: ${doctorName || "_____________________"}`, 418, 466);
  doc.text(`Phone #: ${doctorPhone || "__________________________"}`, 418, 482);
  return doc;
}

// ---------- LIC 622 ----------
const LC = [36, 140, 196, 297, 362, 423, 489, 573, 642, 682, 758];
const L_ROWS = 9;

function licFrame(doc, page, total) {
  doc.setFont("helvetica", "normal"); doc.setFontSize(7.5); doc.setTextColor(0); doc.setDrawColor(0);
  doc.text("State of California - Health and Human Services Agency", 36, 40);
  doc.text("California Department of Social Services", 758, 40, { align: "right" });
  doc.setFontSize(7.5);
  doc.text("LIC 622 (9/19)", 36, 596);
  doc.text(`Page ${page} of ${total}`, 758, 596, { align: "right" });
}

function licTableHead(doc, y, labels, xs) {
  doc.setFillColor(...LIGHT);
  doc.setFont("helvetica", "bold"); doc.setFontSize(7.2);
  doc.rect(xs[0], y, xs[xs.length - 1] - xs[0], 30, "F");
  labels.forEach((l, i) => doc.text(doc.splitTextToSize(l, xs[i + 1] - xs[i] - 4), (xs[i] + xs[i + 1]) / 2, y + 12, { align: "center" }));
  doc.setFont("helvetica", "normal");
}

const DESTRUCTION_TEXT = [
  "INSTRUCTIONS: For facilities other than Residential Care Facilities for the Chronically Ill (RCFCI) and Residential Care Facilities for the Elderly (RCFE), prescription medication that is not taken with a client or resident when services are terminated or otherwise disposed of must be destroyed in the facility by the administrator or designated representative and witnessed by one other adult who is not a client or resident. Medication destruction records must be retained for at least one (1) year.",
  "For RCF-CIs: Prescription medication that is not taken with a resident when placement is terminated or which is not to be retained must be destroyed by the administrator and the facility manager. Medication destruction records must be retained for at least three (3) years.",
  "For RCFEs: Prescription medications which are not taken with a resident when services are terminated, not returned to the issuing pharmacy, not retained in the facility as ordered by the resident's physician and documented in the resident's record, not disposed of according to the established procedures of a hospice agency, or not otherwise disposed of must be destroyed by the administrator and one other adult who is not a resident of the RCFE, in the RCFE. Records documenting destruction of medication must be retained for at least three (3) years.",
];

/**
 * LIC 622: Part I (centrally stored medication) for the resident's active medications, then Part II (destruction record, blank).
 * `admissionDate` is already formatted MM/DD/YYYY or "" (blank, never guessed). A flagged line is shaded.
 */
export function buildLic622Pdf({ facilityName, facilityNumber, administrator, residentName, admissionDate, physician, meds, residentPharmacy }) {
  const doc = newDoc();
  const rows = lic622Rows(meds, { residentPharmacy });
  const medPages = Math.max(2, Math.ceil(rows.length / L_ROWS));
  const total = medPages + 2;
  for (let p = 0; p < medPages; p += 1) {
    if (p > 0) doc.addPage();
    licFrame(doc, p + 1, total);
    let top = 52;
    if (p === 0) {
      doc.setFont("helvetica", "bold"); doc.setFontSize(12.5);
      doc.text("CENTRALLY STORED MEDICATION AND DESTRUCTION RECORD", 36, 80);
      doc.setLineWidth(1.2); doc.line(36, 87, 758, 87); doc.setLineWidth(0.5);
      doc.setFontSize(10); doc.text("I.  CENTRALLY STORED MEDICATION", 40, 106);
      doc.setFont("helvetica", "italic"); doc.setFontSize(8);
      doc.text("INSTRUCTIONS:", 40, 122);
      doc.text(["Centrally stored medications shall be kept in a safe and locked place that", "is not accessible to any person(s) except authorized individuals.  Medication", "records for each client/resident shall be maintained for at least one year."], 122, 122);
      doc.setFont("helvetica", "normal"); doc.setFontSize(7.5);
      doc.rect(600, 115, 158, 58);
      doc.text(`Facility Name: ${facilityName || ""}`.slice(0, 44), 604, 126);
      doc.text(`Facility Number: ${facilityNumber || ""}`, 604, 150);
      doc.rect(36, 173, 722, 30);
      doc.line(340, 173, 340, 203); doc.line(445, 173, 445, 203); doc.line(600, 173, 600, 203);
      doc.setFontSize(7); doc.text("Name:  (Last          First          Middle)", 40, 183);
      doc.setFontSize(8); doc.text(residentName || "", 40, 197);
      doc.setFontSize(7); doc.text("Admission Date:", 344, 183); doc.setFontSize(8); doc.text(admissionDate || "", 344, 197);
      doc.setFontSize(7); doc.text("Attending Physician:", 449, 183); doc.setFontSize(8); doc.text(String(physician || "").slice(0, 36), 449, 197);
      doc.setFontSize(7); doc.text("Administrator:", 604, 183); doc.setFontSize(8); doc.text(String(administrator || "").slice(0, 28), 604, 197);
      top = 205;
    }
    licTableHead(doc, top, ["Medication Name", "Strength/ Quantity", "Instructions Control/Custody", "Expiration Date", "Date Filled", "Date Started", "Prescribing Physician", "Prescription Number", "No. of Refills", "Name of Pharmacy"], LC);
    const rowH = p === 0 ? 38 : 40;
    const startY = top + 30;
    const maxRows = p === 0 ? L_ROWS : Math.floor((570 - startY) / rowH);
    for (let r = 0; r < maxRows; r += 1) {
      const y = startY + r * rowH;
      const row = rows[p * L_ROWS + r];
      for (let c = 0; c < 10; c += 1) {
        if (row && row.flagged) { doc.setFillColor(...FLAG); doc.rect(LC[c], y, LC[c + 1] - LC[c], rowH, "FD"); } else doc.rect(LC[c], y, LC[c + 1] - LC[c], rowH);
      }
      if (row) {
        doc.setFontSize(7);
        const cells = [row.name, row.strength, row.instructions, row.expiration, row.filled, row.started, row.physician, row.rx, row.refills, row.pharmacy];
        cells.forEach((t, c) => { const l = doc.splitTextToSize(String(t || ""), LC[c + 1] - LC[c] - 4).slice(0, 4); doc.text(l, LC[c] + 2, y + 9); });
      }
    }
  }
  // Part II
  const DX = [36, 140, 196, 258, 323, 388, 488, 623, 758];
  for (let q = 0; q < 2; q += 1) {
    doc.addPage(); licFrame(doc, medPages + 1 + q, total);
    let ty = 60;
    if (q === 0) {
      doc.setFont("helvetica", "bold"); doc.setFontSize(10); doc.text("II.  MEDICATION DESTRUCTION RECORD", 40, 70);
      doc.setFont("helvetica", "normal"); doc.setFontSize(7.5);
      ty = 84;
      DESTRUCTION_TEXT.forEach((t) => { const l = doc.splitTextToSize(t, 718); doc.text(l, 40, ty); ty += l.length * 9 + 4; });
      ty += 4;
    }
    licTableHead(doc, ty, ["Medication Name", "Strength/ Quantity", "Date Filled", "Prescription Number", "Disposal Date", "Name of Pharmacy", "Signature of Administrator or Designated Representative", "Signature of Witness Adult Non-Client/Resident"], DX);
    const y0 = ty + 30; const rh = 34;
    for (let r = 0; r < Math.floor((570 - y0) / rh); r += 1) for (let c = 0; c < 8; c += 1) doc.rect(DX[c], y0 + r * rh, DX[c + 1] - DX[c], rh);
  }
  return doc;
}

export { cleanFacilityName, splitFrequency };
