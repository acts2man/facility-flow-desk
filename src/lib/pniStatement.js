import { jsPDF } from "jspdf";
import { format, parseISO } from "date-fns";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";

// PNI reimbursement statement generator. Reuses the letterhead/format style of
// src/lib/statementPdfGenerator.js (clean facility name, address, bookkeeping
// email) but is built purely from the pni_transaction ledger — completely
// decoupled from invoices/payments/credits.

const BOOKKEEPING_EMAIL = "bookkeeping.department02@gmail.com";

const USD = (n) =>
  `$${(Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function txnTime(t) {
  const d = t.transaction_date || t.created_date || t.created_at;
  return d ? new Date(d).getTime() : 0;
}

/**
 * Determine the current "owed cycle": the purchases dated on/after the last
 * time the PNI balance was reimbursed back to $0 (net deposits ≥ purchases),
 * or all purchases if it was never reimbursed.
 *
 * Returns { owed, cyclePurchases (oldest-first), cycleTransactionIds,
 *           cyclePurchaseTotal, cycleDepositTotal }.
 * Note: `owed` here is the cycle figure; callers that want the authoritative
 * account balance should use max(0, totalSpent − totalDeposited).
 */
export function computeOwedCycle(transactions = []) {
  const sorted = [...transactions].sort((a, b) => {
    const ta = txnTime(a), tb = txnTime(b);
    if (ta !== tb) return ta - tb;
    return new Date(a.created_date || a.created_at || 0) - new Date(b.created_date || b.created_at || 0);
  });

  let net = 0;          // running (deposits − purchases)
  let resetIdx = -1;    // last index where the balance was non-owing (net ≥ 0)
  sorted.forEach((t, i) => {
    const amt = Number(t.amount) || 0;
    // Written-off (non-reimbursable) purchases never move the balance — they are
    // not owed. `reimbursable !== false` keeps legacy/null rows reimbursable.
    if (t.txn_type === "deposit") net += amt;
    else if (t.txn_type === "purchase" && t.reimbursable !== false) net -= amt;
    if (net >= 0) resetIdx = i;
  });

  const cycle = sorted.slice(resetIdx + 1);
  const cyclePurchases = cycle.filter(
    (t) => t.txn_type === "purchase" && t.reimbursable !== false,
  );
  const cycleDeposits = cycle.filter((t) => t.txn_type === "deposit");
  const cyclePurchaseTotal = cyclePurchases.reduce((s, t) => s + (Number(t.amount) || 0), 0);
  const cycleDepositTotal = cycleDeposits.reduce((s, t) => s + (Number(t.amount) || 0), 0);

  return {
    owed: Math.max(0, cyclePurchaseTotal - cycleDepositTotal),
    cyclePurchases,
    cycleTransactionIds: cyclePurchases.map((t) => t.id),
    cyclePurchaseTotal,
    cycleDepositTotal,
  };
}

// Fetch an image URL and return a data URL. Rejects for non-image content
// (e.g. PDF receipts) or any fetch failure — callers treat that as
// "receipt on file" rather than embedding.
async function urlToDataUrl(url) {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`fetch ${resp.status}`);
  const blob = await resp.blob();
  if (!blob.type.startsWith("image/")) throw new Error("not an image");
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

function loadImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = dataUrl;
  });
}

function imageFormat(dataUrl) {
  const m = /^data:image\/([a-z0-9+.-]+)/i.exec(dataUrl);
  const t = (m?.[1] || "").toLowerCase();
  if (t.includes("png")) return "PNG";
  if (t.includes("webp")) return "WEBP";
  return "JPEG";
}

/**
 * Build the PNI reimbursement statement PDF. Returns { doc, blob }.
 * Best-effort embeds each purchase's image receipt as an appended page; any
 * receipt that isn't an image or fails to fetch is listed as "receipt on file".
 */
export async function buildPniStatementPdf({
  resident,
  facility,
  owed,
  cyclePurchases = [],
  statementDate,
  recipientEmail,
  recipientName,
}) {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "letter" });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 12;
  const contentWidth = pageWidth - 2 * margin;
  let y = margin;

  const facilityName = (facility?.name || "Care Facility").replace(/^#\d+\s*/, "").trim();
  const facilityAddress = facility?.address || "Mailing Address";
  const facilityEmail = facility?.email || "contact@facility.com";

  // FACILITY HEADER (letterhead) — mirrors statementPdfGenerator.js
  doc.setFontSize(11);
  doc.setFont(undefined, "bold");
  doc.text(facilityName, margin, y);
  y += 5;
  doc.setFontSize(9);
  doc.setFont(undefined, "normal");
  doc.text(facilityAddress, margin, y);
  y += 4;
  doc.text(facilityEmail, margin, y);
  y += 3;
  doc.text(BOOKKEEPING_EMAIL, margin, y);
  y += 9;

  // TITLE
  doc.setFontSize(20);
  doc.setFont(undefined, "bold");
  doc.text("PNI Reimbursement Statement", margin, y);
  y += 9;

  // RESIDENT + DATE
  const residentName = [resident?.first_name, resident?.last_name].filter(Boolean).join(" ") || "Resident";
  doc.setFontSize(11);
  doc.setFont(undefined, "bold");
  doc.text(residentName, margin, y);
  doc.setFont(undefined, "normal");
  doc.setFontSize(9);
  const dateStr = statementDate
    ? format(new Date(statementDate), "MM/dd/yyyy")
    : format(new Date(), "MM/dd/yyyy");
  doc.text(`Statement Date: ${dateStr}`, pageWidth - margin, y, { align: "right" });
  y += 6;

  // REMIT-TO / CONTACT
  doc.setFontSize(9);
  doc.text(
    `Bill To: ${recipientName || "Private-Pay Billing Contact"}${recipientEmail ? ` <${recipientEmail}>` : ""}`,
    margin,
    y,
  );
  y += 4;
  doc.text(
    "Please reimburse the resident's personal-needs (PNI) account for the purchases itemized below.",
    margin,
    y,
  );
  y += 8;

  // ITEMIZED PURCHASES TABLE
  doc.setFont(undefined, "bold");
  doc.setFillColor(220, 220, 220);
  doc.rect(margin, y - 4, contentWidth, 6, "F");
  doc.setFontSize(9);
  doc.text("DATE", margin + 2, y);
  doc.text("DESCRIPTION", margin + 30, y);
  doc.text("AMOUNT", margin + contentWidth - 2, y, { align: "right" });
  y += 6;

  doc.setFont(undefined, "normal");
  doc.setFontSize(9);
  if (cyclePurchases.length === 0) {
    doc.text("No purchases in the current cycle.", margin + 2, y);
    y += 5;
  }
  for (const p of cyclePurchases) {
    if (y > pageHeight - margin - 12) { doc.addPage(); y = margin; }
    const d = p.transaction_date ? format(parseISO(p.transaction_date), "MM/dd/yyyy") : "—";
    const desc = doc.splitTextToSize(p.description || "—", contentWidth - 70)[0];
    doc.text(d, margin + 2, y);
    doc.text(desc, margin + 30, y);
    doc.text(USD(p.amount), margin + contentWidth - 2, y, { align: "right" });
    y += 5;
  }

  y += 2;
  doc.setDrawColor(180);
  doc.line(margin, y, margin + contentWidth, y);
  y += 6;

  // TOTAL OWED
  doc.setFont(undefined, "bold");
  doc.setFontSize(12);
  doc.text("Total Amount Owed", margin + 2, y);
  doc.setTextColor(200, 0, 0);
  doc.text(USD(owed), margin + contentWidth - 2, y, { align: "right" });
  doc.setTextColor(0, 0, 0);
  y += 10;

  doc.setFont(undefined, "normal");
  doc.setFontSize(8);
  doc.text(`Questions: ${facilityEmail} · ${BOOKKEEPING_EMAIL}`, margin, y);

  // APPEND RECEIPTS (best-effort image embedding)
  const onFile = [];
  for (const p of cyclePurchases) {
    if (!p.receipt_url) continue;
    try {
      const dataUrl = await urlToDataUrl(p.receipt_url);
      const img = await loadImage(dataUrl);
      doc.addPage();
      let cy = margin;
      doc.setFontSize(10);
      doc.setFont(undefined, "bold");
      const cap = `Receipt — ${p.description || "Purchase"} (${
        p.transaction_date ? format(parseISO(p.transaction_date), "MM/dd/yyyy") : ""
      }) ${USD(p.amount)}`;
      doc.text(doc.splitTextToSize(cap, contentWidth), margin, cy);
      cy += 7;
      const maxW = contentWidth;
      const maxH = pageHeight - cy - margin;
      const ratio = Math.min(maxW / img.naturalWidth, maxH / img.naturalHeight) || 1;
      doc.addImage(dataUrl, imageFormat(dataUrl), margin, cy, img.naturalWidth * ratio, img.naturalHeight * ratio);
    } catch {
      onFile.push(p); // not an image / fetch failed — list it instead
    }
  }

  if (onFile.length) {
    doc.addPage();
    let cy = margin;
    doc.setFontSize(11);
    doc.setFont(undefined, "bold");
    doc.text("Receipts on file (not embedded)", margin, cy);
    cy += 7;
    doc.setFontSize(9);
    doc.setFont(undefined, "normal");
    for (const p of onFile) {
      if (cy > pageHeight - margin) { doc.addPage(); cy = margin; }
      const d = p.transaction_date ? format(parseISO(p.transaction_date), "MM/dd/yyyy") : "—";
      doc.text(`• ${d} — ${p.description || "Purchase"} — ${USD(p.amount)} — receipt on file`, margin, cy);
      cy += 5;
    }
  }

  return { doc, blob: doc.output("blob") };
}

/**
 * Upload a generated PNI statement PDF Blob to Supabase storage and return the
 * public URL. Reuses the canonical uploadFileToSupabase helper.
 */
export async function uploadPniStatementPdf(blob, { residentId, resident }) {
  const safeLast = (resident?.last_name || "Resident").replace(/[^a-zA-Z0-9._-]/g, "_");
  const filename = `PNI_Statement_${safeLast}_${format(new Date(), "yyyy-MM-dd")}.pdf`;
  const file = new File([blob], filename, { type: "application/pdf" });
  const res = await uploadFileToSupabase(file, "uploadResidentDocument", { resident_id: residentId });
  if (!res.success || !res.publicUrl) throw new Error(res.error || "PDF upload failed");
  return res.publicUrl;
}
