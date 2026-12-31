// The signed training statement attached to a proof-of-correction email (owner rule 2026-12-29):
// "I, <name>, have read Title 22 CCR <section> and understand it." plus the person's signature, printed name and date.
// Browser-side jsPDF, like the other PDFs in src/lib. It names the home and its license only: never a company name.
import { jsPDF } from "jspdf";

export function buildStatementPdf({ homeName, licenseNumber, citationLabel, sentence, personName, signedOn, signatureDataUrl }) {
  const doc = new jsPDF({ unit: "pt", format: "letter" });
  const left = 72;
  const width = doc.internal.pageSize.getWidth() - left * 2;
  let y = 84;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.text("Training statement", left, y);
  y += 28;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(11);
  const head = [
    homeName ? `Home: ${String(homeName).replace(/^#\d+\s*/, "").trim()}` : null,
    licenseNumber ? `License number: ${licenseNumber}` : null,
    citationLabel ? `Citation: ${citationLabel}` : null,
  ].filter(Boolean);
  for (const line of head) {
    for (const part of doc.splitTextToSize(line, width)) { doc.text(part, left, y); y += 16; }
  }
  y += 18;
  doc.setFontSize(13);
  for (const part of doc.splitTextToSize(sentence, width)) { doc.text(part, left, y); y += 20; }
  y += 30;
  if (signatureDataUrl) {
    doc.addImage(signatureDataUrl, "PNG", left, y, 220, 70);
  }
  y += 78;
  doc.setDrawColor(60);
  doc.line(left, y, left + 260, y);
  y += 14;
  doc.setFontSize(10);
  doc.text("Signature", left, y);
  y += 30;
  doc.setFontSize(12);
  doc.text(`Printed name: ${personName}`, left, y);
  y += 20;
  doc.text(`Date: ${signedOn}`, left, y);
  return doc.output("blob");
}
