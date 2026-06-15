import * as XLSX from "xlsx";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { format } from "date-fns";

// Shared report exporters. Each takes a single payload so callers can build it
// once and feed it to whichever format the user picks:
//   { filename, title?, headers: string[], rows: (string|number)[][] }
// `filename` is the base name (no extension); `title` is used by the PDF only.

function csvCell(val) {
  const str = String(val ?? "");
  return str.includes(",") || str.includes('"') || str.includes("\n")
    ? `"${str.replace(/"/g, '""')}"`
    : str;
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export function exportCSV({ filename, headers, rows }) {
  const lines = [headers.map(csvCell).join(","), ...rows.map(r => r.map(csvCell).join(","))];
  downloadBlob(new Blob([lines.join("\n")], { type: "text/csv" }), `${filename}.csv`);
}

export function exportXLSX({ filename, headers, rows }) {
  const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Report");
  XLSX.writeFile(wb, `${filename}.xlsx`);
}

export function exportPDF({ filename, title, headers, rows }) {
  const doc = new jsPDF({ orientation: "landscape" });
  const heading = `${title ? `${title} — ` : ""}${format(new Date(), "yyyy-MM-dd")}`;
  doc.setFontSize(12);
  doc.text(heading, 14, 14);
  autoTable(doc, {
    head: [headers],
    body: rows,
    startY: 20,
    styles: { fontSize: 8 },
    headStyles: { fillColor: [55, 65, 81] },
  });
  doc.save(`${filename}.pdf`);
}
