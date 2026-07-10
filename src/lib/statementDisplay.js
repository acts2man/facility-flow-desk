import { format, parseISO } from "date-fns";

// ---------------------------------------------------------------------------
// Customer-facing statement display helpers (pure, no I/O, no DB writes).
//
// These collapse the internal bookkeeping model (voids, intercompany
// re-applications, ICT/LLC references, stored line-item memos) down to what a
// resident/payer should actually see on their Resident Account Statement. Used
// by the desktop StatementsTab, the on-screen StatementLedger, the mobile
// statement page, and the PDF generator so all four stay consistent.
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

const VOID_TOKEN = "[VOIDED";
// A returned / bounced / unpaid check is the ONE kind of void a customer should
// still see (as a reversal). Every other void is an internal correction.
const RETURNED_RE = /return|bounce|unpaid/i;
// The void note is written as "[VOIDED <ISO-datetime> by <who>: <reason>]";
// pull the date the check was returned out of that stamp for the statement line.
const VOID_DATE_RE = /\[VOIDED\s+(\d{4}-\d{2}-\d{2})/i;

// Date (YYYY-MM-DD) a returned check was voided, parsed from its void note.
// null when no stamp is present.
export function returnedCheckDate(pmt) {
  const m = String(pmt?.notes || "").match(VOID_DATE_RE);
  return m ? m[1] : null;
}

// Collapse any physical check reference to a plain "Check {number}" label.
//   - "ICT CHK1006500 1039-EH Harrison" → "Check 1006500"  (via /CHK0*(\d+)/)
//   - "0001234" / "Check #1234"          → "Check 1234"     (strip non-digits,
//                                                             then leading zeros)
// This is purely a LABEL for one physical check. It NEVER dedupes or merges
// rows: two distinct checks (e.g. 1006500 and 1006501) resolve to two distinct
// labels and stay two separate lines.
export function checkNumberLabel(pmt) {
  const ref = String(pmt?.reference_number || "");
  const chk = ref.match(/CHK0*(\d+)/i);
  const digits = chk ? chk[1] : ref.replace(/\D/g, "").replace(/^0+/, "");
  return digits ? `Check ${digits}` : "Check";
}

// Classify a payment for the customer-facing statement.
//   → { visible, returned, checkLabel }
// - Internal voids (is_soft_deleted, or notes containing "[VOIDED") are HIDDEN.
// - EXCEPT returned/bounced/unpaid checks, which stay VISIBLE as a reversal so
//   the customer sees why their balance did not go down.
// - Everything else is a normal, visible payment.
//
// Because internal voids are hidden here, each PHYSICAL check ends up with
// exactly one visible record — so there is no need to (and we must not) collapse
// or merge payment rows downstream.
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
// raw (already filtered) invoices + payments. Pure and JSON-serialisable so the
// desktop tables, mobile view, and PDF generator all render from ONE source.
//
//   {
//     charges:  [{ id, date, number, monthKey, description, status, amount, balance }]  // service month asc
//     payments: [{ id, date, reference, appliedTo, appliedMonthKey, amount, returned, returnedDate }]  // applied first, returned last
//     outstanding: [{ monthKey, month, balance, note }]
//     totals: { totalCharges, totalPaymentsApplied, balanceDue }
//   }
export function buildAccountStatement(invoices = [], payments = []) {
  const invMap = {};
  for (const inv of invoices) if (inv?.id != null) invMap[inv.id] = inv;

  // CHARGES — every non-void invoice, sorted by service month ascending.
  const charges = invoices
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
  for (const pmt of payments) {
    const cls = classifyPayment(pmt);
    if (!cls.visible) continue;
    const inv = pmt?.invoice_id != null ? invMap[pmt.invoice_id] : null;
    const row = {
      id: pmt.id,
      date: pmt.payment_date || pmt.created_date || null,
      reference: cls.checkLabel,
      appliedTo: inv ? invoiceServiceMonth(inv) : "—",
      appliedMonthKey: inv ? serviceMonthKey(inv) : "",
      amount: Math.abs(Number(pmt.amount || 0)),
      returned: cls.returned,
      returnedDate: cls.returned ? returnedCheckDate(pmt) : null,
    };
    (cls.returned ? returned : applied).push(row);
  }
  const byDate = (a, b) => String(a.date || "").localeCompare(String(b.date || ""));
  applied.sort(byDate);
  returned.sort(byDate);

  // TOTALS. Total Payments Applied excludes returned checks. Balance Due is the
  // headline: Total Charges − Total Payments Applied.
  const totalCharges = charges.reduce((s, c) => s + c.amount, 0);
  const totalPaymentsApplied = applied.reduce((s, p) => s + p.amount, 0);
  const balanceDue = totalCharges - totalPaymentsApplied;

  return {
    charges,
    payments: [...applied, ...returned],
    outstanding: outstandingByMonth(invoices, payments),
    totals: { totalCharges, totalPaymentsApplied, balanceDue },
  };
}
