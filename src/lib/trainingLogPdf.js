import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";

/**
 * "Employee Orientation / 40hrs Training" log, laid out like the paper form the homes use:
 * name, start and completion dates, one row per topic (dates filled from the CRM), blank initial boxes,
 * and signature lines. Pure model first (tested), then the drawing.
 */
export function buildTrainingLogModel({ staffName, llc, modules, entries }) {
  const live = (entries || []).filter((e) => !e.voided_at && (!llc || !e.llc_id || e.llc_id === llc.llc_id));
  const initial = (modules || []).filter((m) => m.kind === "initial_40");
  const rows = initial.map((m) => {
    const mine = live.filter((e) => e.module_key === m.module_key).map((e) => e.entry_date).filter(Boolean).sort();
    const hours = live.filter((e) => e.module_key === m.module_key).reduce((n, e) => n + Number(e.hours || 0), 0);
    const range = mine.length === 0 ? "" : mine[0] === mine[mine.length - 1] ? mine[0] : `${mine[0]} - ${mine[mine.length - 1]}`;
    return { topic: `${m.title} (${Number(m.hours || 0)} hrs)`, dates: range, recorded: hours };
  });
  const all = live.map((e) => e.entry_date).filter(Boolean).sort();
  return {
    name: staffName || "",
    company: llc?.llc_name || "",
    start: all[0] || "",
    completion: llc?.initial_completed_on || "",
    totalHours: live.reduce((n, e) => n + Number(e.hours || 0), 0),
    rows,
  };
}

export function downloadTrainingLog(input) {
  const m = buildTrainingLogModel(input);
  const doc = new jsPDF({ unit: "pt", format: "letter" });
  doc.setFontSize(14).text("Employee Orientation / 40hrs Training", 306, 48, { align: "center" });
  doc.setFontSize(8).text("Training is based on watching and discussing DVDs, attending in-service trainings, shadowing the Administrator/Licensee and 20 hours of hands-on training.", 306, 64, { align: "center", maxWidth: 520 });
  doc.setFontSize(10);
  doc.text(`Name: ${m.name}`, 40, 92);
  doc.text(`Start Date: ${m.start}`, 260, 92);
  doc.text(`Completion Date: ${m.completion}`, 410, 92);
  if (m.company) doc.text(`Company: ${m.company}`, 40, 108);
  autoTable(doc, {
    startY: 120,
    head: [["Training Topics", "Start Date / End Date", "Staff Initial", "Admin Initial"]],
    body: m.rows.map((r) => [r.topic, r.dates, "", ""]),
    styles: { fontSize: 9, minCellHeight: 34, valign: "middle" },
    headStyles: { fillColor: [235, 235, 235], textColor: 20 },
    columnStyles: { 0: { cellWidth: 230 }, 1: { cellWidth: 130 }, 2: { cellWidth: 80 }, 3: { cellWidth: 80 } },
  });
  const y = (doc.lastAutoTable?.finalY || 600) + 36;
  doc.text(`Hours recorded in the CRM: ${m.totalHours} of 40`, 40, y - 14);
  doc.line(40, y + 20, 270, y + 20);
  doc.line(320, y + 20, 560, y + 20);
  doc.text("Employee Signature", 40, y + 34);
  doc.text("Licensee/Admin Signature", 320, y + 34);
  doc.save(`training-log-${(m.name || "staff").replace(/\s+/g, "-").toLowerCase()}.pdf`);
}
