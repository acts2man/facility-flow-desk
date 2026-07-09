import { format, parseISO } from "date-fns";

// ---------------------------------------------------------------------------
// Customer-facing statement display helpers (pure, no I/O, no DB writes).
//
// These collapse the internal bookkeeping model (voids, intercompany
// re-applications, ICT/LLC references, stored line-item memos) down to what a
// resident/payer should actually see on their account statement. Used by the
// desktop StatementsTab, the mobile statement page, and the PDF generator so
// all three stay consistent.
// ---------------------------------------------------------------------------

// Service-month label for an invoice, derived from period_start and formatted
// "Month YYYY" (e.g. "February 2026"). This is the ONLY thing a customer should
// see in the Description column for a charge — never a stored "– Room & Board"
// suffix or any internal line-item memo. Falls back to the invoice date, then an
// em dash, if period_start is missing or unparseable.
export function invoiceServiceMonth(inv) {
  const src = inv?.period_start || inv?.date || inv?.created_date || null;
  if (!src) return "—";
  try {
    const d = parseISO(src);
    if (isNaN(d.getTime())) return "—";
    return format(d, "MMMM yyyy");
  } catch {
    return "—";
  }
}

const VOID_TOKEN = "[VOIDED";
// A returned / bounced / unpaid check is the ONE kind of void a customer should
// still see (as a reversal). Every other void is an internal correction.
const RETURNED_RE = /return|bounce|unpaid/i;

// Collapse any physical check reference to a plain "Check {number}" label.
// Intercompany re-applications carry references like "ICT CHK0001234" (with
// method "intercompany"); a normal deposit carries the bare, possibly
// zero-padded, check number. Both must read as the same customer-facing check,
// which is what auto-collapses a mis-deposited check (original hidden, the
// intercompany re-application shown) to a single line.
export function checkNumberLabel(pmt) {
  const ref = String(pmt?.reference_number || "");
  const method = pmt?.method || "";
  let digits = "";
  if (method === "intercompany" || /^ICT CHK/i.test(ref)) {
    const m = ref.match(/CHK0*(\d+)/i);
    digits = m ? m[1] : "";
  } else {
    digits = ref.replace(/\D/g, "").replace(/^0+/, "");
  }
  return digits ? `Check ${digits}` : "Check";
}

// Classify a payment for the customer-facing statement.
//   → { visible, returned, checkLabel }
// - Internal voids (is_soft_deleted, or notes containing "[VOIDED") are HIDDEN.
// - EXCEPT returned/bounced/unpaid checks, which stay VISIBLE as a reversal so
//   the customer sees why their balance did not go down.
// - Everything else is a normal, visible payment.
export function classifyPayment(pmt) {
  const notes = pmt?.notes || "";
  const voided = pmt?.is_soft_deleted === true || notes.includes(VOID_TOKEN);
  if (voided) {
    if (RETURNED_RE.test(notes)) {
      return { visible: true, returned: true, checkLabel: checkNumberLabel(pmt) };
    }
    return { visible: false, returned: false, checkLabel: "" };
  }
  return { visible: true, returned: false, checkLabel: checkNumberLabel(pmt) };
}
