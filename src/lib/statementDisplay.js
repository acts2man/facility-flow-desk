import { format, parseISO } from "date-fns";

// ---------------------------------------------------------------------------
// Customer-facing statement display helpers (pure, no I/O, no DB writes).
//
// These collapse the internal bookkeeping model (voids, reinstatements,
// intercompany re-applications, ICT/LLC references, stored line-item memos) down
// to what a resident/payer should actually see on their Resident Account
// Statement. Used by the desktop StatementsTab, the on-screen StatementLedger,
// the mobile statement page, and the PDF generator so all four stay consistent.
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

// Stable YYYY-MM key for an invoice's service month — used to sort the Charges
// table and the Outstanding-by-Month rollup ascending. ISO strings sort
// lexicographically, so a plain slice is enough.
export function serviceMonthKey(inv) {
  const src = inv?.period_start || inv?.date || inv?.created_date || null;
  return src ? String(src).slice(0, 7) : "";
}

// Remaining balance on an invoice = total − amount_paid. Computed here (not read
// from a stored inv.balance) so the statement's Outstanding-by-Month rollup is
// always a pure function of total and applied payments. $0.00 (or negative,
// clamped by callers) once fully paid.
export function invoiceBalance(inv) {
  return Number(inv?.total || 0) - Number(inv?.amount_paid || 0);
}

// Customer-facing status for a charge line:
//   "Paid"    → balance <= 0
//   "Partial" → 0 < amount_paid < total (some but not all applied)
//   "Open"    → amount_paid == 0
export function invoiceStatus(inv) {
  const paid = Number(inv?.amount_paid || 0);
  if (invoiceBalance(inv) <= 0) return "Paid";
  if (paid > 0) return "Partial";
  return "Open";
}

// An invoice is "billed in arrears" when its billing date lands in a LATER
// calendar month than the service month it covers (e.g. a January charge billed
// on 07/03). Drives the optional muted "(billed in arrears)" note in the
// Outstanding-by-Month block and the footer line — data-driven, never hardcoded.
export function isBilledInArrears(inv) {
  const svc = inv?.period_start;
  const billed = inv?.date;
  if (!svc || !billed) return false;
  try {
    const s = parseISO(svc);
    const b = parseISO(billed);
    if (isNaN(s.getTime()) || isNaN(b.getTime())) return false;
    return b.getFullYear() > s.getFullYear() ||
      (b.getFullYear() === s.getFullYear() && b.getMonth() > s.getMonth());
  } catch {
    return false;
  }
}

// A returned / bounced / unpaid check is the ONE kind of void a customer should
// still see (as a reversal). Every other void is an internal correction.
const RETURNED_RE = /return|bounce|unpaid/i;

// The payment lifecycle is recorded as appended note markers:
//   "[VOIDED <when> by <who>: <reason>]"      → payment voided
//   "[Reinstated <when> by <who>: <reason>]"  → a prior void undone
// The LAST marker in the note is the current state, and it is authoritative over
// the is_soft_deleted flag (which can be left stale after a reinstatement — e.g.
// an intercompany check erroneously voided during cleanup, then reinstated).
const MARKER_RE = /\[(VOIDED|Reinstated)\b([^\]]*)\]/gi;

function lastLifecycleMarker(notes) {
  let m;
  let last = null;
  MARKER_RE.lastIndex = 0;
  while ((m = MARKER_RE.exec(notes)) !== null) {
    last = { voided: /^v/i.test(m[1]), body: m[2] || "" };
  }
  return last;
}

// Date (YYYY-MM-DD) a returned check was returned. Prefer an explicit MM/DD/YYYY
// date written in the void reason (the true return date, e.g. "returned unpaid
// (bounced) 07/06/2026"); fall back to the [VOIDED <ISO>] timestamp.
export function returnedCheckDate(pmt) {
  const notes = String(pmt?.notes || "");
  const md = notes.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (md) return `${md[3]}-${md[1].padStart(2, "0")}-${md[2].padStart(2, "0")}`;
  const iso = notes.match(/\[VOIDED\s+(\d{4}-\d{2}-\d{2})/i);
  return iso ? iso[1] : null;
}

// Collapse any physical check reference to a plain "Check {number}" label.
//   - "ICT CHK1006500 1039-EH Harrison" → "Check 1006500"  (via /CHK0*(\d+)/)
//   - "0001006733" / "Check #1234"       → "Check 1006733" / "Check 1234"
//                                          (strip non-digits, then leading zeros)
//   - a truncated/blank reference ("6686", null) falls back to an explicit
//     "check #NNNNN" written in the notes → "Check 1006686".
// This is purely a LABEL for one physical check. It NEVER dedupes or merges
// rows: two distinct checks (1006500 vs 1006501) resolve to two distinct labels
// and stay two separate lines.
export function checkNumberLabel(pmt) {
  const ref = String(pmt?.reference_number || "");
  const chk = ref.match(/CHK0*(\d+)/i);
  if (chk) return `Check ${chk[1]}`;
  let digits = ref.replace(/\D/g, "").replace(/^0+/, "");
  // A full check number here is 5+ digits; if the reference is shorter/blank
  // (truncated or unrecorded), recover it from an explicit "check #NNNNN" note.
  if (digits.length < 5) {
    const m = String(pmt?.notes || "").match(/check\s*#?\s*0*(\d{5,})/i);
    if (m) digits = m[1];
  }
  return digits ? `Check ${digits}` : "Check";
}

// Bare digits of a payment's check number (or "") — used to key the
// earliest-deposit-date lookup so an intercompany re-application shows the date
// the check was received, not the internal ICT date.
function rawCheckNumber(pmt) {
  const m = checkNumberLabel(pmt).match(/Check (\d+)/);
  return m ? m[1] : "";
}

// Classify a payment for the customer-facing statement.
//   → { visible, returned, checkLabel }
// - A payment whose current lifecycle state is VOIDED is HIDDEN…
// - …EXCEPT returned/bounced/unpaid checks, which stay VISIBLE as a reversal so
//   the customer sees why their balance did not go down.
// - A REINSTATED payment (last marker "[Reinstated …]") is active and visible,
//   even if is_soft_deleted is still true.
//
// Because internal voids are hidden here, each PHYSICAL check ends up with
// exactly one visible record — so there is no need to (and we must not) collapse
// or merge payment rows downstream.
export function classifyPayment(pmt) {
  const notes = pmt?.notes || "";
  const marker = lastLifecycleMarker(notes);
  const voided = marker ? marker.voided : pmt?.is_soft_deleted === true;
  if (voided) {
    const reason = marker ? marker.body : notes;
    if (RETURNED_RE.test(reason)) {
      return { visible: true, returned: true, checkLabel: checkNumberLabel(pmt) };
    }
    return { visible: false, returned: false, checkLabel: "" };
  }
  return { visible: true, returned: false, checkLabel: checkNumberLabel(pmt) };
}

// Outstanding-by-Month rollup — derived from the SAME charge data as the Charges
// table (never a separate list). One row per non-void invoice with a remaining
// balance > 0: { monthKey, month, balance, note }, sorted by service month asc.
//
// `payments` is used ONLY to annotate rows (not to build them): a month whose
// shortfall is a returned/bounced check gets "(replacement check pending)";
// otherwise an arrears charge gets "(billed in arrears)". These rows always sum
// to Balance Due because Balance Due = Σ(total) − Σ(applied payments) and each
// invoice's amount_paid already nets out its applied payments.
export function outstandingByMonth(invoices = [], payments = []) {
  const invMap = {};
  for (const inv of invoices) if (inv?.id != null) invMap[inv.id] = inv;

  // Service months carrying a visible returned check (attributed via invoice_id).
  const returnedMonths = new Set();
  for (const pmt of payments) {
    if (!classifyPayment(pmt).returned) continue;
    const inv = pmt?.invoice_id != null ? invMap[pmt.invoice_id] : null;
    const key = inv ? serviceMonthKey(inv) : "";
    if (key) returnedMonths.add(key);
  }

  return invoices
    .filter((inv) => inv?.status !== "void" && invoiceBalance(inv) > 0)
    .map((inv) => {
      const key = serviceMonthKey(inv);
      let note = "";
      if (returnedMonths.has(key)) note = "replacement check pending";
      else if (isBilledInArrears(inv)) note = "billed in arrears";
      return { monthKey: key, month: invoiceServiceMonth(inv), balance: invoiceBalance(inv), note };
    })
    .sort((a, b) => a.monthKey.localeCompare(b.monthKey));
}

// Build the entire customer-facing Resident Account Statement view model from
// raw invoices + payments. Pure and JSON-serialisable so the desktop tables,
// mobile view, and PDF generator all render from ONE source.
//
// opts.year (e.g. 2026) scopes the statement to a single service year — charges
// to invoices whose service month is in that year, and payments to those applied
// to an in-scope invoice (unattached payments by payment_date). Pass null for
// full history.
//
//   {
//     charges:  [{ id, date, number, monthKey, description, status, amount, balance, arrears }]  // service month asc
//     payments: [{ id, date, checkNumber, reference, appliedTo, appliedMonthKey, amount, returned, returnedDate }]  // applied first, returned last
//     outstanding: [{ monthKey, month, balance, note }]
//     totals: { totalCharges, totalPaymentsApplied, balanceDue }
//   }
export function buildAccountStatement(invoices = [], payments = [], opts = {}) {
  const year = opts.year != null ? String(opts.year) : null;

  const scopedInvoices = invoices.filter((inv) => year == null || serviceMonthKey(inv).startsWith(year));
  const invMap = {};
  for (const inv of scopedInvoices) if (inv?.id != null) invMap[inv.id] = inv;

  const scopedPayments = payments.filter((pmt) => {
    if (pmt?.invoice_id != null) return !!invMap[pmt.invoice_id];
    return year == null || String(pmt?.payment_date || "").startsWith(year);
  });

  // Earliest deposit date per physical check — across ALL scoped payments,
  // including the hidden originals — so an intercompany re-application shows the
  // date the check was actually received, not the internal ICT transfer date.
  const earliestByCheck = {};
  for (const pmt of scopedPayments) {
    const num = rawCheckNumber(pmt);
    const d = pmt?.payment_date || null;
    if (!num || !d) continue;
    if (!earliestByCheck[num] || String(d) < String(earliestByCheck[num])) earliestByCheck[num] = d;
  }

  // CHARGES — every non-void invoice, sorted by service month ascending.
  const charges = scopedInvoices
    .filter((inv) => inv?.status !== "void")
    .map((inv) => ({
      id: inv.id,
      date: inv.date || inv.created_date || null,
      number: inv.number || "",
      monthKey: serviceMonthKey(inv),
      description: invoiceServiceMonth(inv),
      status: invoiceStatus(inv),
      amount: Number(inv.total || 0),
      balance: invoiceBalance(inv),
      arrears: isBilledInArrears(inv),
    }))
    .sort(
      (a, b) =>
        a.monthKey.localeCompare(b.monthKey) ||
        String(a.date || "").localeCompare(String(b.date || "")),
    );

  // PAYMENTS — visible only; internal voids already dropped by classifyPayment.
  // Each physical check is exactly one visible row (no merging/dedupe). Returned
  // checks render as a reversal and are appended after the applied rows.
  const applied = [];
  const returned = [];
  for (const pmt of scopedPayments) {
    const cls = classifyPayment(pmt);
    if (!cls.visible) continue;
    const inv = pmt?.invoice_id != null ? invMap[pmt.invoice_id] : null;
    const num = rawCheckNumber(pmt);
    const row = {
      id: pmt.id,
      date: (num && earliestByCheck[num]) || pmt.payment_date || pmt.created_date || null,
      checkNumber: num,
      reference: cls.checkLabel,
      appliedTo: inv ? invoiceServiceMonth(inv) : "—",
      appliedMonthKey: inv ? serviceMonthKey(inv) : "",
      amount: Math.abs(Number(pmt.amount || 0)),
      returned: cls.returned,
      returnedDate: cls.returned ? returnedCheckDate(pmt) : null,
    };
    (cls.returned ? returned : applied).push(row);
  }
  const sortRows = (a, b) =>
    String(a.date || "").localeCompare(String(b.date || "")) ||
    (Number(a.checkNumber || 0) - Number(b.checkNumber || 0));
  applied.sort(sortRows);
  returned.sort(sortRows);

  // TOTALS. Total Payments Applied excludes returned checks. Balance Due is the
  // headline: Total Charges − Total Payments Applied.
  const totalCharges = charges.reduce((s, c) => s + c.amount, 0);
  const totalPaymentsApplied = applied.reduce((s, p) => s + p.amount, 0);
  const balanceDue = totalCharges - totalPaymentsApplied;

  return {
    charges,
    payments: [...applied, ...returned],
    outstanding: outstandingByMonth(scopedInvoices, scopedPayments),
    totals: { totalCharges, totalPaymentsApplied, balanceDue },
  };
}
