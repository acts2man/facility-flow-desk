import { jsPDF } from "jspdf";
import { format, parseISO } from "date-fns";
import { uploadFileToSupabase } from "@/lib/supabaseStorageClient";
import { fetchStoredFile } from "@/lib/storageFetch";
import { todayLA, laDateOf } from "@/lib/dateLA";

// PNI reimbursement statement generator. Reuses the letterhead/format style of
// src/lib/statementPdfGenerator.js (clean facility name, address, bookkeeping
// email) but is built purely from the pni_transaction ledger — completely
// decoupled from invoices/payments/credits.

// The one contact line on every PNI PDF, printed once, in the header (Troy,
// 2026-11-15). Replaces the facility email + shared bookkeeping login.
export const PNI_QUESTIONS_LINE = "Questions: contact billing@sacseniorcarecrm.com";

/**
 * Statement Date text (MM/dd/yyyy). A date-only string ("2026-11-13") must NOT
 * go through new Date(): that reads it as midnight UTC, which formats as the
 * PREVIOUS day in Pacific. Parse it as a calendar date; with no date, use today
 * in Pacific time. Shared by the ledger and the reimbursement statement.
 */
export function pniStatementDateText(statementDate) {
  // A bare calendar date is used as written; a full timestamp is converted to
  // its Pacific date (slicing "2026-11-14T03:30:00Z" would give the UTC day).
  const ymd = /^\d{4}-\d{2}-\d{2}$/.test(String(statementDate || "").trim())
    ? String(statementDate).trim()
    : (statementDate ? laDateOf(statementDate) : null) || todayLA();
  return format(parseISO(ymd), "MM/dd/yyyy");
}

/**
 * Who has the money, in plain words. A PNI balance above zero is money on the
 * resident's account (credit); below zero means more was spent than deposited,
 * so money is owed. Used by the ledger PDF and the PNI tab so color and label
 * always agree. Cents are rounded first so -0.004 reads as zero.
 *   credit -> green, "Credit on account"; owed -> red, "Amount owed"; zero -> none.
 */
export function pniBalanceTone(balance) {
  const cents = Math.round((Number(balance) || 0) * 100);
  if (cents > 0) return { tone: "credit", label: "Credit on account", rgb: [5, 150, 105] };
  if (cents < 0) return { tone: "owed", label: "Amount owed", rgb: [225, 29, 72] };
  return { tone: "zero", label: "", rgb: [0, 0, 0] };
}

const USD = (n) =>
  `$${(Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// A voided or soft-deleted entry is removed from the account entirely — it never
// counts toward any balance/owed total. Shared by PniTab (screen) and the ledger
// PDF so the two can never disagree.
export const isPniRemoved = (t) => !!t?.voided_at || !!t?.deleted_at;

/**
 * Account totals from a raw pni_transaction list — the single implementation
 * used by the PNI tab and the ledger PDF. Voided/soft-deleted rows and
 * written-off (reimbursable === false) purchases never count.
 */
export function computePniTotals(transactions = []) {
  let totalDeposited = 0, totalSpent = 0;
  for (const t of transactions) {
    if (isPniRemoved(t)) continue;
    const amt = Number(t.amount) || 0;
    if (t.txn_type === "deposit") totalDeposited += amt;
    else if (t.txn_type === "purchase" && t.reimbursable !== false) totalSpent += amt;
  }
  return { totalDeposited, totalSpent, balance: totalDeposited - totalSpent };
}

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
  // Voided or soft-deleted entries are removed from the account entirely — they
  // never affect the owed cycle, the reset points, or which transactions land on
  // a statement.
  const active = transactions.filter((t) => !isPniRemoved(t));
  const sorted = [...active].sort((a, b) => {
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
  // Signs the link first once the receipt's bucket is private; falls back to the stored link if that fails.
  const resp = await fetchStoredFile(url);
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
 *
 * @param {string|null} [payUrl] - the resident's /pay-pni/<token> URL, printed
 *   directly beneath Total Amount Owed. OPTIONAL IN THE STRICT SENSE: pass null
 *   (or nothing) and the statement renders exactly as it did before. A pay link
 *   is never allowed to block a statement, so the caller mints best-effort and
 *   hands over null on any failure — see fetchPniPayLinkForStatement.
 */
export async function buildPniStatementPdf({
  resident,
  facility,
  owed,
  cyclePurchases = [],
  statementDate,
  recipientEmail,
  recipientName,
  payUrl = null,
}) {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "letter" });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 12;
  const contentWidth = pageWidth - 2 * margin;
  let y = margin;

  const facilityName = (facility?.name || "Care Facility").replace(/^#\d+\s*/, "").trim();
  const facilityAddress = facility?.address || "Mailing Address";

  // FACILITY HEADER (letterhead) — mirrors statementPdfGenerator.js
  doc.setFontSize(11);
  doc.setFont(undefined, "bold");
  doc.text(facilityName, margin, y);
  y += 5;
  doc.setFontSize(9);
  doc.setFont(undefined, "normal");
  doc.text(facilityAddress, margin, y);
  y += 4;
  doc.text(PNI_QUESTIONS_LINE, margin, y);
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
  const dateStr = pniStatementDateText(statementDate);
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

  // Keep the closing block whole. Total + pay link + footer is ~30mm and the
  // purchases loop only breaks pages for its own next row, so a statement whose
  // itemization happens to end near the bottom margin used to run the footer off
  // the page — and now has a pay link to lose as well. The one thing on this
  // document a family must not fail to see is how much they owe and how to pay
  // it, so it moves to a fresh page rather than being clipped.
  if (y > pageHeight - margin - 30) { doc.addPage(); y = margin; }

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

  // PAY ONLINE — deliberately here, directly under the figure it settles,
  // rather than in the footer with the contact addresses. A family reading this
  // document has just been told what they owe; the way to pay it belongs in the
  // same glance, not eight lines down past the receipts.
  //
  // THE URL IS PRINTED AS TEXT, not only as a clickable annotation. These
  // statements get printed on paper and handed over — a link that exists only
  // as a PDF hyperlink is invisible to somebody holding a sheet of paper and
  // typing it into a phone. The text IS the deliverable; the annotation on top
  // of it is a convenience for whoever opens the PDF on a screen.
  if (payUrl) {
    doc.setFont(undefined, "bold");
    doc.setFontSize(9);
    doc.text("Pay online:", margin + 2, y);
    const labelWidth = doc.getTextWidth("Pay online: ");
    doc.setFont(undefined, "normal");
    doc.setTextColor(0, 51, 153);
    doc.text(payUrl, margin + 2 + labelWidth, y);
    // Clickable region over the text we just drew, for on-screen readers.
    doc.link(margin + 2 + labelWidth, y - 3, doc.getTextWidth(payUrl), 4, { url: payUrl });
    doc.setTextColor(0, 0, 0);
    y += 5;
    doc.setFontSize(8);
    doc.setTextColor(90, 90, 90);
    doc.text(
      "Card or bank payment. The page shows the balance owed at the time you open it.",
      margin + 2,
      y,
    );
    doc.setTextColor(0, 0, 0);
    y += 7;
  }

  doc.setFont(undefined, "normal");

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
 * Build the PNI ACCOUNT LEDGER PDF. Returns { doc, blob }.
 *
 * This is an INFORMATIONAL statement of account — distinct from the
 * reimbursement statement (buildPniStatementPdf) above. It lists EVERY
 * transaction chronologically (all deposits AND all purchases) with a running
 * balance, and closes with Total Deposited / Total Spent / Current Balance —
 * never "Total Owed". It creates no pni_statement row and is available for any
 * resident regardless of whether anything is owed (CEPS requires a ledger for
 * every resident). Reuses the same letterhead / recipient plumbing as the
 * reimbursement statement so branding stays consistent.
 *
 * The deposits-only / $0-spent case renders cleanly (deposits + running balance
 * + current balance, no purchase rows); an empty transaction list renders a
 * "No PNI activity" line rather than erroring.
 */
export async function buildPniLedgerPdf({
  resident,
  facility,
  transactions = [],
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

  // FACILITY HEADER (letterhead) — mirrors buildPniStatementPdf
  doc.setFontSize(11);
  doc.setFont(undefined, "bold");
  doc.text(facilityName, margin, y);
  y += 5;
  doc.setFontSize(9);
  doc.setFont(undefined, "normal");
  doc.text(facilityAddress, margin, y);
  y += 4;
  doc.text(PNI_QUESTIONS_LINE, margin, y);
  y += 9;

  // TITLE — account ledger, NOT a reimbursement statement/bill.
  doc.setFontSize(20);
  doc.setFont(undefined, "bold");
  doc.text("PNI Account Ledger", margin, y);
  y += 9;

  // RESIDENT + DATE
  const residentName = [resident?.first_name, resident?.last_name].filter(Boolean).join(" ") || "Resident";
  doc.setFontSize(11);
  doc.setFont(undefined, "bold");
  doc.text(residentName, margin, y);
  doc.setFont(undefined, "normal");
  doc.setFontSize(9);
  const dateStr = pniStatementDateText(statementDate);
  doc.text(`Statement Date: ${dateStr}`, pageWidth - margin, y, { align: "right" });
  y += 6;

  // PREPARED-FOR / CONTACT (informational — no remittance instruction)
  doc.setFontSize(9);
  doc.text(
    `Prepared for: ${recipientName || "Private-Pay Billing Contact"}${recipientEmail ? ` <${recipientEmail}>` : ""}`,
    margin,
    y,
  );
  y += 4;
  doc.text(
    "Informational account ledger of all personal-needs (PNI) deposits and purchases. Not a reimbursement request.",
    margin,
    y,
  );
  y += 8;

  // Running balance, oldest-first. Same rules as the on-screen PNI ledger in
  // PniTab: soft-deleted rows are hidden entirely; voided and written-off rows
  // stay visible but do not move the balance and carry no per-row balance ("—").
  // Totals come from computePniTotals (the same function the screen uses).
  const visibleTxns = transactions.filter((t) => !t.deleted_at);
  const oldestFirst = [...visibleTxns].sort((a, b) => txnTime(a) - txnTime(b));
  let run = 0;
  const ledgerRows = oldestFirst.map((t) => {
    const amt = Number(t.amount) || 0;
    const isDeposit = t.txn_type === "deposit";
    const voided = !!t.voided_at;
    const writtenOff = t.txn_type === "purchase" && t.reimbursable === false;
    const inactive = voided || writtenOff;
    if (!inactive) {
      if (isDeposit) run += amt;
      else if (t.txn_type === "purchase") run -= amt;
    }
    return { t, amt, isDeposit, voided, writtenOff, running: inactive ? null : run };
  });
  const { totalDeposited, totalSpent, balance: currentBalance } = computePniTotals(transactions);

  // Column anchors (two right-aligned numeric columns at the right edge).
  const colDate = margin + 2;
  const colType = margin + 22;
  const colDesc = margin + 44;
  const colSrc = margin + 96;
  const colAmtR = margin + contentWidth - 34;
  const colBalR = margin + contentWidth - 2;

  const drawHeader = () => {
    doc.setFont(undefined, "bold");
    doc.setFillColor(220, 220, 220);
    doc.rect(margin, y - 4, contentWidth, 6, "F");
    doc.setFontSize(8);
    doc.text("DATE", colDate, y);
    doc.text("TYPE", colType, y);
    doc.text("DESCRIPTION", colDesc, y);
    doc.text("SOURCE / REF", colSrc, y);
    doc.text("AMOUNT", colAmtR, y, { align: "right" });
    doc.text("BALANCE", colBalR, y, { align: "right" });
    y += 6;
    doc.setFont(undefined, "normal");
  };
  drawHeader();

  doc.setFontSize(8);
  if (ledgerRows.length === 0) {
    doc.text("No PNI activity on file.", colDate, y);
    y += 5;
  }
  for (const r of ledgerRows) {
    if (y > pageHeight - margin - 24) { doc.addPage(); y = margin; drawHeader(); doc.setFontSize(8); }
    const t = r.t;
    const d = t.transaction_date ? format(parseISO(t.transaction_date), "MM/dd/yyyy") : "—";
    const baseType = r.isDeposit ? "Deposit" : (r.writtenOff ? "Purchase (WO)" : "Purchase");
    const typeLabel = r.voided ? `${baseType} (Void)` : baseType;
    const desc = doc.splitTextToSize(t.description || "—", colSrc - colDesc - 2)[0] || "—";
    const srcRaw = r.isDeposit
      ? ([t.source_name, t.reference_number ? `#${t.reference_number}` : null].filter(Boolean).join(" · ") || "—")
      : "—";
    const src = doc.splitTextToSize(srcRaw, colAmtR - colSrc - 4)[0] || "—";

    doc.text(d, colDate, y);
    doc.text(typeLabel, colType, y);
    doc.text(desc, colDesc, y);
    doc.text(src, colSrc, y);

    // Amount — color-coded (deposit green, purchase red, written-off grey).
    if (r.writtenOff || r.voided) doc.setTextColor(120, 120, 120);
    else if (r.isDeposit) doc.setTextColor(5, 150, 105);
    else doc.setTextColor(225, 29, 72);
    doc.text(`${r.isDeposit ? "+" : "−"}${USD(r.amt)}`, colAmtR, y, { align: "right" });
    doc.setTextColor(0, 0, 0);

    // Balance — green while money is on account, red while money is owed.
    if (r.running != null) doc.setTextColor(...pniBalanceTone(r.running).rgb);
    doc.text(r.running == null ? "—" : USD(r.running), colBalR, y, { align: "right" });
    doc.setTextColor(0, 0, 0);
    y += 5;
  }

  y += 2;
  doc.setDrawColor(180);
  doc.line(margin, y, margin + contentWidth, y);
  y += 6;

  // TOTALS — account summary (never "owed").
  doc.setFont(undefined, "normal");
  doc.setFontSize(9);
  doc.text("Total Deposited", colSrc, y);
  doc.setTextColor(5, 150, 105);
  doc.text(USD(totalDeposited), colBalR, y, { align: "right" });
  doc.setTextColor(0, 0, 0);
  y += 5;
  doc.text("Total Spent", colSrc, y);
  doc.setTextColor(225, 29, 72);
  doc.text(USD(totalSpent), colBalR, y, { align: "right" });
  doc.setTextColor(0, 0, 0);
  y += 6;
  doc.setFont(undefined, "bold");
  doc.setFontSize(12);
  doc.text("Current Balance", colSrc, y);
  const tone = pniBalanceTone(currentBalance);
  doc.setTextColor(...tone.rgb);
  doc.text(USD(currentBalance), colBalR, y, { align: "right" });
  if (tone.label) {
    y += 5;
    doc.setFont(undefined, "normal");
    doc.setFontSize(9);
    doc.text(tone.label, colBalR, y, { align: "right" });
  }
  doc.setTextColor(0, 0, 0);
  y += 10;

  return { doc, blob: doc.output("blob") };
}

/**
 * Upload a generated PNI PDF Blob to Supabase storage and return the public URL.
 * Reuses the canonical uploadFileToSupabase helper. `label` distinguishes the
 * document kind in the filename ("Statement" for reimbursement statements,
 * "Ledger" for the informational account ledger) and defaults to "Statement" so
 * existing callers are unchanged.
 */
export async function uploadPniStatementPdf(blob, { residentId, resident, label = "Statement" }) {
  const safeLast = (resident?.last_name || "Resident").replace(/[^a-zA-Z0-9._-]/g, "_");
  const filename = `PNI_${label}_${safeLast}_${format(new Date(), "yyyy-MM-dd")}.pdf`;
  const file = new File([blob], filename, { type: "application/pdf" });
  const res = await uploadFileToSupabase(file, "uploadResidentDocument", { resident_id: residentId });
  if (!res.success || !res.publicUrl) throw new Error(res.error || "PDF upload failed");
  return res.publicUrl;
}
