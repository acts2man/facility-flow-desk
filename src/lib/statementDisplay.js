import { format, parseISO } from "date-fns";
import { formatFacilityDisplayName, cleanNameForPayable } from "@/lib/facilityNames";
import { payerBrandLabel } from "@/lib/payerCanonical";
import { isCarePayment } from "@/lib/paymentKind";

// ---------------------------------------------------------------------------
// Customer-facing statement display helpers (pure, no I/O, no DB writes).
//
// These collapse the internal bookkeeping model (voids, reinstatements,
// intercompany re-applications, ICT/LLC references, stored line-item memos) down
// to what a resident/payer should actually see on their Resident Account
// Statement — grouped by HOME (facility), each home carrying its own billing
// entity. Used by the desktop StatementsTab, the on-screen StatementLedger, the
// mobile statement page, and the PDF generator so all four stay consistent.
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

const toNum = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round2 = (n) => Math.round(n * 100) / 100;

// A credit memo that was applied to another invoice. Its credit already sits on
// the target invoice's credits_applied, so it is NOT printed as a separate
// negative charge (that would count the same credit twice once credits are
// shown). An unapplied credit memo still prints, as a credit line.
export function isCreditMemo(inv) {
  return inv?.invoice_type === "credit_memo" || inv?.status === "credit_memo";
}
export function isAppliedCreditMemo(inv) {
  return isCreditMemo(inv) && inv?.applied_to_invoice_id != null;
}

// A bad-debt write-off row (CreditMemoDialog "Write-Off"): its own negative
// invoice row with invoice_type 'write_off'. The same amount is also added to
// the target invoice's write_offs_applied, which is what the statement shows,
// so the row itself is never printed (that would subtract it twice).
export function isWriteOffRecord(inv) {
  return inv?.invoice_type === "write_off";
}

// Credits applied to an invoice (credit memos, legacy QuickBooks credits).
export function invoiceCreditsApplied(inv) {
  return round2(Math.max(0, toNum(inv?.credits_applied)));
}

// Amount written off on an invoice. A partial write-off is recorded in
// write_offs_applied. An invoice with status 'write_off' is a FULL write-off and
// owes nothing (recomputeInvoiceBalance forces its balance to 0); some of those
// carry no write_offs_applied, so whatever was not paid or credited is the
// written-off part (and its balance is exactly $0, as stored).
export function invoiceWriteOff(inv) {
  const recorded = Math.max(0, toNum(inv?.write_offs_applied));
  if (inv?.status === "write_off") {
    // A full write-off owes exactly $0 (recomputeInvoiceBalance), so the
    // written-off part is whatever was not paid or credited.
    const rest = toNum(inv?.total) - toNum(inv?.amount_paid) - invoiceCreditsApplied(inv);
    return round2(Math.max(0, rest));
  }
  return round2(recorded);
}

// Remaining balance on an invoice, the same formula as the invoice's own
// balance (src/lib/invoiceBalance.js / CLAUDE.md §17):
//   total − amount_paid − credits_applied − write_offs_applied
// Computed here (not read from a stored inv.balance) so the statement stays a
// pure function of the invoice's parts. $0.00 (or negative) once settled.
export function invoiceBalance(inv) {
  return round2(
    toNum(inv?.total) - toNum(inv?.amount_paid) - invoiceCreditsApplied(inv) - invoiceWriteOff(inv),
  );
}

// Customer-facing status for a charge line:
//   "Written off" → settled, and a write-off cleared what was not paid
//   "Paid"        → balance <= 0
//   "Partial"     → something applied (payment, credit or write-off), balance left
//   "Open"        → nothing applied
export function invoiceStatus(inv) {
  const paid = toNum(inv?.amount_paid);
  const applied = paid + invoiceCreditsApplied(inv) + invoiceWriteOff(inv);
  if (invoiceBalance(inv) <= 0) return invoiceWriteOff(inv) > 0 ? "Written off" : "Paid";
  if (applied > 0) return "Partial";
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

// Board & Care wording, driven by facility_type — never by resident name.
// A genuine room_and_board home keeps "Room and Board"; everything else
// (main, bed_lease, …) reads "Board and Care".
export function accountLabelForFacilityType(facilityType) {
  return facilityType === "room_and_board" ? "Room and Board" : "Board and Care";
}

// Homes billed under the Sacramento Senior Care umbrella (room_and_board and
// bed_lease) render from that org rather than an individual LLC.
export function isUmbrellaFacilityType(facilityType) {
  return facilityType === "room_and_board" || facilityType === "bed_lease";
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

// Customer-facing Reference label for a payment row. A real check number →
// "Check NNNN"; otherwise fall back to the payment method (ACH / EFT / card /
// cash) so a non-check payment never shows a bogus "Check".
export function paymentReferenceLabel(pmt) {
  const label = checkNumberLabel(pmt);
  if (/^Check \d/.test(label)) return label;
  const method = String(pmt?.method || "").toLowerCase();
  if (method === "ach") return "ACH Payment";
  if (method === "eft") return "EFT";
  if (method === "wire") return "Wire Transfer";
  if (method === "card" || method === "credit_card") return "Card Payment";
  if (method === "cash") return "Cash";
  const ref = String(pmt?.reference_number || "").trim();
  if (ref && !/^check$/i.test(ref) && !/^0+$/.test(ref)) return ref;
  return "Payment";
}

// Classify a payment for the customer-facing statement.
//   → { visible, returned, checkLabel }
// - A payment whose current lifecycle state is VOIDED is HIDDEN…
// - …EXCEPT returned/bounced/unpaid checks, which stay VISIBLE as a reversal so
//   the customer sees why their balance did not go down.
// - A REINSTATED payment (last marker "[Reinstated …]") is active and visible,
//   even if is_soft_deleted is still true.
// - A payment with status 'returned' is a returned check (visible reversal,
//   not counted as paid), unless its note carries a [VOIDED]/[Reinstated]
//   marker, which then decides as above.
//
// Because internal voids are hidden here, each PHYSICAL check ends up with
// exactly one visible record — so there is no need to (and we must not) collapse
// or merge payment rows downstream.
export function classifyPayment(pmt) {
  const notes = pmt?.notes || "";
  const marker = lastLifecycleMarker(notes);
  // A payment whose status is 'returned' is a bounced check even when nobody
  // voided it (the return was recorded by setting the status alone). It shows
  // as a reversal and is not counted as paid. When the note carries a
  // lifecycle marker, the marker decides, exactly as before.
  if (pmt?.status === "returned" && !marker) {
    return { visible: true, returned: true, checkLabel: checkNumberLabel(pmt) };
  }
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

// Outstanding-by-Month rollup for ONE home section — derived from the SAME
// charge data as the section's Charges table (never a separate list). One row
// per non-void invoice with a remaining balance > 0.
//
// `payments` annotates rows (returned/bounced check → "replacement check
// pending"; otherwise an arrears charge → "billed in arrears"). `payerLabels`
// (payer_alias_id → short label) disambiguates rows that share a service month
// within the section: each such row gets a `label` of "June 2026 — MasterCare LT"
// vs "June 2026 — Private Pay". Rows always sum to the section balance.
export function outstandingByMonth(invoices = [], payments = [], payerLabels = {}) {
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

  const rows = invoices
    .filter((inv) => inv?.status !== "void" && invoiceBalance(inv) > 0)
    .map((inv) => {
      const key = serviceMonthKey(inv);
      let note = "";
      if (returnedMonths.has(key)) note = "replacement check pending";
      else if (isBilledInArrears(inv)) note = "billed in arrears";
      return {
        monthKey: key,
        month: invoiceServiceMonth(inv),
        balance: invoiceBalance(inv),
        payer: payerLabels[inv.payer_alias_id] || "",
        note,
      };
    })
    .sort((a, b) => a.monthKey.localeCompare(b.monthKey));

  // Disambiguate duplicate service months within the section by appending the
  // payer to each colliding row's label.
  const counts = {};
  for (const r of rows) counts[r.monthKey] = (counts[r.monthKey] || 0) + 1;
  for (const r of rows) {
    r.label = counts[r.monthKey] > 1 && r.payer ? `${r.month} — ${r.payer}` : r.month;
  }
  return rows;
}

// Build one home section's view (charges / payments / outstanding / subtotal).
function buildSectionView(invoices, payments, invMapAll, earliestByCheck, payerLabels) {
  const charges = invoices
    .filter((inv) => inv?.status !== "void" && !isCreditMemo(inv) && !isWriteOffRecord(inv))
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
      payerId: inv.payer_alias_id || null,
    }))
    .sort(
      (a, b) =>
        a.monthKey.localeCompare(b.monthKey) ||
        String(a.date || "").localeCompare(String(b.date || "")),
    );

  const applied = [];
  const returned = [];
  for (const pmt of payments) {
    const cls = classifyPayment(pmt);
    if (!cls.visible) continue;
    const inv = pmt?.invoice_id != null ? invMapAll[pmt.invoice_id] : null;
    const num = rawCheckNumber(pmt);
    const row = {
      id: pmt.id,
      date: (num && earliestByCheck[num]) || pmt.payment_date || pmt.created_date || null,
      checkNumber: num,
      reference: paymentReferenceLabel(pmt),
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

  // Credits and write-offs: one line per invoice that carries them, plus any
  // credit memo that was never applied to an invoice. These are what make the
  // statement's balance equal each invoice's balance due (a written-off part is
  // not owed). Display only: nothing here changes a stored amount.
  const adjustments = [];
  for (const inv of invoices) {
    if (inv?.status === "void") continue;
    if (isWriteOffRecord(inv)) continue; // shown on its target's write_offs_applied
    if (isCreditMemo(inv)) {
      if (isAppliedCreditMemo(inv)) continue; // already on its target's credits_applied
      const amt = round2(Math.abs(toNum(inv.total)));
      if (amt > 0) {
        adjustments.push({
          id: `${inv.id}:credit`, kind: "credit", label: "Credit",
          date: inv.date || inv.created_date || null, number: inv.number || "",
          appliedTo: "Account", appliedMonthKey: serviceMonthKey(inv), amount: amt,
        });
      }
      continue;
    }
    const base = {
      date: inv.date || inv.created_date || null,
      number: inv.number || "",
      appliedTo: invoiceServiceMonth(inv),
      appliedMonthKey: serviceMonthKey(inv),
    };
    const credit = invoiceCreditsApplied(inv);
    if (credit > 0) adjustments.push({ id: `${inv.id}:credit`, kind: "credit", label: "Credit", ...base, amount: credit });
    const writeOff = invoiceWriteOff(inv);
    if (writeOff > 0) adjustments.push({ id: `${inv.id}:write_off`, kind: "write_off", label: "Write-off", ...base, amount: writeOff });
  }
  adjustments.sort(
    (a, b) =>
      a.appliedMonthKey.localeCompare(b.appliedMonthKey) ||
      String(a.number).localeCompare(String(b.number)) ||
      a.kind.localeCompare(b.kind),
  );

  const totalCharges = round2(charges.reduce((s, c) => s + c.amount, 0));
  const totalPaymentsApplied = round2(applied.reduce((s, p) => s + p.amount, 0));
  const totalCredits = round2(adjustments.filter((a) => a.kind === "credit").reduce((s, a) => s + a.amount, 0));
  const totalWriteOffs = round2(adjustments.filter((a) => a.kind === "write_off").reduce((s, a) => s + a.amount, 0));
  const totalAdjustments = round2(totalCredits + totalWriteOffs);

  return {
    charges,
    payments: [...applied, ...returned],
    adjustments,
    outstanding: outstandingByMonth(invoices, payments, payerLabels),
    subtotal: {
      totalCharges,
      totalPaymentsApplied,
      totalCredits,
      totalWriteOffs,
      totalAdjustments,
      balance: round2(totalCharges - totalPaymentsApplied - totalAdjustments),
    },
  };
}

// Build the entire customer-facing Resident Account Statement view model,
// GROUPED BY HOME (facility). Pure and JSON-serialisable so the desktop tables,
// mobile view, and PDF generator all render from ONE source.
//
// opts.year        — scope to a single service year (charges by service month,
//                    payments by their applied invoice). null = full history.
// opts.facilityMeta — { [facility_id]: { displayName, homeName, payableName,
//                    homeAddress, homeNumber, facilityType, isUmbrella,
//                    accountLabel } }  (see buildFacilityMeta)
// opts.payerLabels  — { [payer_alias_id]: brand label } for OBM disambiguation.
//
//   {
//     sections: [{ facilityId, displayName, homeName, payableName, homeAddress,
//                  homeNumber, isUmbrella, accountLabel, charges, payments, adjustments,
//                  outstanding, subtotal:{ totalCharges, totalPaymentsApplied, totalCredits,
//                  totalWriteOffs, totalAdjustments, balance } }],
//     totals: { totalCharges, totalPaymentsApplied, totalCredits, totalWriteOffs, balanceDue },
//     letterhead: { name, address } | null,   // present when all homes share an entity
//     multiHome: boolean,
//   }
export function buildAccountStatement(invoices = [], payments = [], opts = {}) {
  const year = opts.year != null ? String(opts.year) : null;
  const facilityMeta = opts.facilityMeta || {};
  const payerLabels = opts.payerLabels || {};

  const scopedInvoices = invoices.filter((inv) => year == null || serviceMonthKey(inv).startsWith(year));
  const invMap = {};
  for (const inv of scopedInvoices) if (inv?.id != null) invMap[inv.id] = inv;

  const scopedPayments = payments.filter((pmt) => {
    // PR2: a card surcharge / ACH processing fee is its own accounting_payment
    // row carrying the care row's invoice_id, but it is NOT money applied to the
    // invoice — it is cost recovery coded to expense category 550. It must never
    // print as a payment line, never reduce a section subtotal, and never reduce
    // the Balance Due on a resident's statement. Excluding it HERE is deliberate:
    // this is the single gate every downstream statement consumer (applied
    // payments, totals, the PDF) draws from, so one filter covers all of them.
    if (!isCarePayment(pmt)) return false;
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

  // Group invoices + payments by home (facility_id). Payments follow their
  // applied invoice's home; unattached payments fall back to their own facility.
  const facilityOrder = [];
  const invByFac = {};
  const payByFac = {};
  const seen = (fid) => { if (!facilityOrder.includes(fid)) facilityOrder.push(fid); };
  for (const inv of scopedInvoices) {
    const fid = inv.facility_id || "__none__";
    (invByFac[fid] ||= []).push(inv);
    seen(fid);
  }
  for (const pmt of scopedPayments) {
    const inv = pmt.invoice_id != null ? invMap[pmt.invoice_id] : null;
    const fid = (inv && inv.facility_id) || pmt.facility_id || "__none__";
    (payByFac[fid] ||= []).push(pmt);
    seen(fid);
  }

  const sections = facilityOrder.map((fid) => {
    const meta = facilityMeta[fid] || {};
    const view = buildSectionView(invByFac[fid] || [], payByFac[fid] || [], invMap, earliestByCheck, payerLabels);
    return {
      facilityId: fid === "__none__" ? null : fid,
      displayName: meta.displayName || "",
      homeName: meta.homeName || "",
      payableName: meta.payableName || "",
      homeAddress: meta.homeAddress || "",
      homeNumber: meta.homeNumber != null ? Number(meta.homeNumber) : null,
      isUmbrella: meta.isUmbrella != null ? !!meta.isUmbrella : isUmbrellaFacilityType(meta.facilityType),
      accountLabel: meta.accountLabel || accountLabelForFacilityType(meta.facilityType),
      ...view,
    };
  });

  // Order homes by home number ascending; umbrella / unnumbered homes last.
  sections.sort((a, b) => {
    const an = a.homeNumber == null ? Infinity : a.homeNumber;
    const bn = b.homeNumber == null ? Infinity : b.homeNumber;
    return an - bn || String(a.displayName).localeCompare(String(b.displayName));
  });

  const totalCharges = round2(sections.reduce((s, sec) => s + sec.subtotal.totalCharges, 0));
  const totalPaymentsApplied = round2(sections.reduce((s, sec) => s + sec.subtotal.totalPaymentsApplied, 0));
  const totalCredits = round2(sections.reduce((s, sec) => s + sec.subtotal.totalCredits, 0));
  const totalWriteOffs = round2(sections.reduce((s, sec) => s + sec.subtotal.totalWriteOffs, 0));
  const balanceDue = round2(totalCharges - totalPaymentsApplied - totalCredits - totalWriteOffs);

  // Letterhead is the HOME display name (never the LLC): a single home's display
  // name, or — across homes sharing one billing entity — that shared payable
  // name (e.g. "Golden Heritage Senior Care" for the #13 + #17 homes).
  const payables = [...new Set(sections.map((s) => s.payableName).filter(Boolean))];
  const letterhead = sections.length
    ? {
        name: sections.length === 1
          ? sections[0].displayName
          : payables.length === 1 ? payables[0] : sections[0].displayName,
        address: sections.length === 1 ? sections[0].homeAddress : "",
      }
    : null;

  return {
    sections,
    totals: { totalCharges, totalPaymentsApplied, totalCredits, totalWriteOffs, balanceDue },
    letterhead,
    multiHome: sections.length > 1,
  };
}

// payer_alias_id → short customer-facing BRAND label ("MasterCare", "Private
// Pay"), from the PayerAlias list — the same canonical dispatch invoices use.
export function buildPayerLabels(payerAliases = []) {
  const map = {};
  for (const a of payerAliases) if (a?.id) map[a.id] = payerBrandLabel(a);
  return map;
}

// facility_id → statement metadata, derived with the SAME name logic invoices
// use (src/lib/facilityNames.js + billing_entity.display_name) — never the LLC:
//   displayName  — home name shown on the letterhead / section header (strip #NN)
//   homeName     — section-band label (blank for an umbrella home, so a single
//                  umbrella statement matches the classic reference)
//   payableName  — the "make checks payable to" short name (billing_entity
//                  display_name, e.g. "Golden Heritage Senior Care" for the "II"
//                  home too), fallback cleanNameForPayable(name)
// Umbrella homes (room_and_board / bed_lease) render + pay to "Sacramento Senior
// Care".
export function buildFacilityMeta(facilities = [], billingEntities = []) {
  const beById = {};
  for (const be of billingEntities) if (be?.id) beById[be.id] = be;
  const meta = {};
  for (const f of facilities) {
    if (!f?.id) continue;
    const ft = f.facility_type || "";
    const umbrella = isUmbrellaFacilityType(ft);
    const display = formatFacilityDisplayName(f.name);
    const be = f.billing_entity_id ? beById[f.billing_entity_id] : null;
    meta[f.id] = {
      displayName: umbrella ? "Sacramento Senior Care" : display,
      homeName: umbrella ? "" : display,
      payableName: umbrella ? "Sacramento Senior Care" : be?.display_name || cleanNameForPayable(f.name),
      homeAddress: umbrella ? "" : f.address || "",
      homeNumber: f.home_number != null && f.home_number !== "" ? Number(f.home_number) : null,
      facilityType: ft,
      isUmbrella: umbrella,
      accountLabel: accountLabelForFacilityType(ft),
    };
  }
  return meta;
}
