// SSC Bed Lease Program — SBA Cover Sheet.
//
// The cover sheet is the one-page summary SSC hands the leased home after a
// resident is wrapped: it states the combined SBA rate, the monthly rate the
// home receives, and who is responsible for the resident's private-pay portion.
// The home signs it.
//
// It is FACILITY-FACING, which sets two hard rules on what may appear on it:
// SSC's retention of the combined rate is never shown (see the sscRatePct
// comment below), and nothing may promise a payout schedule (see
// BED_LEASE_REMINDERS). Both are load-bearing, not stylistic.
//
// SOURCE OF TRUTH: the resident's active wrapped `bed_lease_payout_rate` row,
// which is written by the wrap_bed_lease_resident RPC. This module RE-DISPLAYS
// that row — it never invents a second payout formula. The two arrangements,
// straight from the RPC:
//
//   charity / LOA  (payout_model 'wrapped_loa')     monthly_payout = combined × 0.60 + pp_portion
//   non-charity    (payout_model 'wrapped_no_loa')  monthly_payout = combined × 0.70
//
// so on the sheet:
//
//   charity      New SSC Rate = combined × 0.60 ; SSC also advances the resident
//                portion, so the home receives New SSC Rate + resident portion
//                (= the stored monthly_payout).
//   non-charity  New SSC Rate = combined × 0.70 (= the stored monthly_payout);
//                the resident pays their own portion straight to the home, so
//                the home's total is New SSC Rate + resident portion even though
//                SSC only remits the first part.
//
// See the "How to Complete the SBA Cover Sheet (Bed Lease)" Team Hub article for
// the manual version of the same arithmetic.

import { jsPDF } from "jspdf";
import { todayLA } from "@/lib/dateLA";

// ResidentDocument.document_type for a generated cover sheet. Deliberately NOT
// added to WRAP_PACKET_DOCS (src/lib/wrapPacket.js): the cover sheet goes to the
// leased home, not to MasterCare, and adding it there would move the
// packet-complete gate and desync submit-wrap-packet's copy of the type list.
export const SBA_COVER_SHEET_DOC_TYPE = "sba_cover_sheet";

// The wrapped payout models. Anything else (flat_recup, room_and_board) is not
// a wrap and has no cover sheet.
export const WRAPPED_PAYOUT_MODELS = Object.freeze(["wrapped_loa", "wrapped_no_loa"]);

// Every recup rate in the system is the flat $4,500/mo bed-lease rate, and those
// rows carry no combined/mc/pp breakdown. When a wrapped resident has no prior
// rate segment on file at all, the sheet still has to state what the home was
// getting before, so fall back to that flat rate.
export const DEFAULT_PREVIOUS_SSC_RATE = 4500;

// Round to cents, half-up. Matches the RPC's round(numeric, 2); the epsilon
// keeps float noise like 4739.999999998 from landing a cent low. Amounts here
// are always positive.
export function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });

/** Money for the sheet — always two decimals, so columns line up. */
export function money(n) {
  if (n == null || !Number.isFinite(Number(n))) return "—";
  return usd.format(round2(n));
}

/**
 * "June 1, 2026" from a YYYY-MM-DD string, without going through `new Date(str)`
 * (which parses a bare date as UTC and can render the previous day in Pacific
 * time). Returns "—" when unparseable.
 */
export function formatDateLong(val) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(val ?? ""));
  if (!m) return "—";
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
    .toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
}

// Sort key for rate segments: latest effective_start first, ties broken by
// created_at. Same ordering BedLeaseDetail uses to find a resident's most-recent
// rate, so the two agree on which segment is "current".
function byRecencyDesc(a, b) {
  return (
    String(b.effective_start || "").localeCompare(String(a.effective_start || "")) ||
    String(b.created_at || "").localeCompare(String(a.created_at || ""))
  );
}

/**
 * The resident's active wrapped rate — the row the cover sheet describes.
 *
 * Prefers a rate at the given home when one exists (a resident who moved between
 * leased homes can carry rows for both), otherwise takes the most recent active
 * wrapped rate. Returns null when the resident has not been wrapped.
 *
 * @param {Array<object>} rates every bed_lease_payout_rate row for the resident
 * @param {string|null} facilityId the leased home in context, if any
 */
export function pickActiveWrappedRate(rates, facilityId = null) {
  const wrapped = (rates || [])
    .filter(r => r?.status === "active" && WRAPPED_PAYOUT_MODELS.includes(r?.payout_model))
    .sort(byRecencyDesc);
  if (wrapped.length === 0) return null;
  return (facilityId && wrapped.find(r => r.facility_id === facilityId)) || wrapped[0];
}

/**
 * The rate segment immediately before `rate` — whatever the home was being paid
 * until the wrap took effect. Returns null when there is no earlier segment.
 */
export function pickPreviousRate(rates, rate) {
  if (!rate) return null;
  return (
    (rates || [])
      .filter(r => r && r.id !== rate.id && String(r.effective_start || "") <= String(rate.effective_start || ""))
      .sort(byRecencyDesc)[0] || null
  );
}

/**
 * Everything the cover sheet prints, derived from one wrapped rate row.
 *
 * @param {object}  args.rate          the active wrapped bed_lease_payout_rate row
 * @param {object=} args.previousRate  the segment before it (null → $4,500 default)
 * @param {string}  args.residentName  resolved by the caller (discharged residents included)
 * @param {string}  args.homeName      leased home, "#NN " prefix already stripped
 * @param {string=} args.preparedOn    YYYY-MM-DD; defaults to today in Pacific time
 * @returns {object} model, or `{ error }` when the rate carries no usable figures
 */
export function buildSbaCoverSheetModel({ rate, previousRate = null, residentName, homeName, preparedOn = null }) {
  if (!rate) return { error: "This resident has no active wrapped payout rate to build a cover sheet from." };

  const isCharity = rate.loa === true || rate.payout_model === "wrapped_loa";
  const mc = rate.mc_portion == null ? null : Number(rate.mc_portion);
  const storedPp = rate.pp_portion == null ? null : Number(rate.pp_portion);
  const storedMonthly = Number(rate.monthly_payout);

  // combined_rate is the stored value; older rows predate it, so fall back to
  // mc + pp when at least one side is on file.
  let combined = rate.combined_rate == null ? null : Number(rate.combined_rate);
  if (combined == null && (mc != null || storedPp != null)) combined = (mc || 0) + (storedPp || 0);
  if (combined == null || !Number.isFinite(combined) || combined <= 0) {
    return { error: "This wrapped rate has no combined SBA rate on file, so the cover-sheet math cannot be shown. Add the MC and resident portions to the rate first." };
  }

  // The share of the combined rate that SSC PAYS. SSC's retention (the
  // complement) is internal and is deliberately NOT modelled or printed — this
  // sheet is facility-facing.
  const sscRatePct = isCharity ? 60 : 70;
  const newSscRate = round2(combined * (sscRatePct / 100));

  // Resident portion. On a charity wrap the RPC's identity
  // (monthly_payout = combined × 0.60 + pp) lets us recover it from the stored
  // payout when the column itself is empty — that is the same formula, not a
  // second one. On a non-charity wrap the payout does not contain the resident
  // portion, so an empty column stays empty.
  let residentPortion = storedPp;
  if (residentPortion == null && isCharity && Number.isFinite(storedMonthly)) {
    residentPortion = round2(storedMonthly - newSscRate);
  }
  const hasResidentPortion = residentPortion != null && Number.isFinite(residentPortion);

  // What the home receives in total, either way: SSC's payment plus the resident
  // portion. Charity → SSC remits both (this equals the stored monthly_payout);
  // non-charity → SSC remits New SSC Rate and the resident pays their part.
  const totalToFacility = round2(newSscRate + (hasResidentPortion ? residentPortion : 0));

  // On a charity wrap the total must equal what SSC actually pays out. If the
  // stored figures disagree (a hand-edited legacy row), say so on the sheet
  // rather than printing a number the payout run will not honour.
  const reconciles =
    !isCharity || !Number.isFinite(storedMonthly) || Math.abs(totalToFacility - storedMonthly) < 0.011;

  const previousSscRate =
    previousRate && Number.isFinite(Number(previousRate.monthly_payout))
      ? round2(Number(previousRate.monthly_payout))
      : DEFAULT_PREVIOUS_SSC_RATE;

  return {
    residentName: residentName || "—",
    homeName: homeName || "—",
    isCharity,
    arrangementLabel: isCharity ? "Charity (LOA)" : "Non-Charity (No LOA)",
    effectiveDate: rate.effective_start || null,
    preparedOn: preparedOn || todayLA(),
    mcPortion: mc,
    residentPortion: hasResidentPortion ? residentPortion : null,
    combined: round2(combined),
    sscRatePct,
    newSscRate,
    previousSscRate,
    previousRateIsDefault: !previousRate,
    totalToFacility,
    storedMonthlyPayout: Number.isFinite(storedMonthly) ? round2(storedMonthly) : null,
    reconciles,
  };
}

/** `SBA Cover Sheet - Jane Doe - 2026-06-01.pdf` */
export function sbaCoverSheetFilename(model) {
  const safeName = String(model?.residentName || "Resident").replace(/[^A-Za-z0-9 _-]/g, "").trim() || "Resident";
  return `SBA Cover Sheet - ${safeName} - ${model?.effectiveDate || model?.preparedOn || "undated"}.pdf`;
}

// ---------------------------------------------------------------------------
// Boilerplate
//
// Confirmed against the real WITH-LOA and NO-LOA SBA cover-sheet templates. This
// is the only copy of the prose — edit it HERE, and mind the two standing rules:
//
//   1. NO SSC-retention figure. What SSC withholds from the combined rate is
//      internal. The sheet shows the combined rate and what the facility gets;
//      it never shows the withhold amount or percentage.
//   2. NO payout-schedule language. The Master•Care reminder in
//      BED_LEASE_REMINDERS is the only payment-timing statement allowed. Do not
//      add "issued monthly", a due date, or a day of the month — payment timing
//      genuinely depends on Master•Care, so promising a schedule here would
//      commit SSC to something it does not control.
//
// ---------------------------------------------------------------------------

/** Charity/LOA only — SSC fronts the resident's portion. */
export const TEMPORARY_PRIVATE_PAY_ADVANCE_HEADING = "Temporary Private Pay Advance";
export function temporaryPrivatePayAdvanceText(model) {
  const portion = model?.residentPortion == null ? "the resident's monthly portion" : `the resident's monthly portion of ${money(model.residentPortion)}`;
  return (
    `This resident has an approved Letter of Authorization (LOA). Sacramento Senior Care advances ` +
    `${portion} to the facility on the resident's behalf, and that advance is already included in the Total ` +
    `Monthly Resident Rate above — the facility receives the full amount in a single payment from SSC ` +
    `and does not bill the resident separately.\n\n` +
    `The advance is a temporary accommodation, not a waiver of the resident's obligation. If the resident's ` +
    `income, benefits, or eligibility change, SSC may discontinue the advance and the resident's portion reverts ` +
    `to the resident's responsibility. SSC will notify the facility in writing before any such change takes effect.`
  );
}

/** Non-charity only — the home collects the resident portion itself. */
export const RESIDENT_PORTION_HEADING = "Resident Portion — Billed by the Facility";
export function residentPortionDirectText(model) {
  const portion = model?.residentPortion == null ? "the resident's monthly portion" : `the resident's monthly portion of ${money(model.residentPortion)}`;
  return (
    `This resident does not have a Letter of Authorization. Sacramento Senior Care pays the facility the New SSC ` +
    `Rate of ${money(model?.newSscRate)} and nothing further.\n\n` +
    `The facility is solely responsible for billing and collecting ${portion} directly from the resident or their ` +
    `responsible party. SSC does not advance, guarantee, or collect the resident portion, and non-payment by the ` +
    `resident does not increase SSC's monthly obligation to the facility.`
  );
}

export const BED_LEASE_REMINDERS_HEADING = "Important Bed Lease Reminders";
// PAYMENT TIMING: the Master•Care reminder below is the ONLY payment-timing
// language allowed on this sheet. Nothing here may promise a payout schedule —
// no "payouts are issued monthly", no due dates, no day-of-month. If you add a
// reminder, check it against that rule first.
export const BED_LEASE_REMINDERS = Object.freeze([
  "The amounts above are the complete monthly rate for this resident's bed. No additional charges may be billed to Sacramento Senior Care without prior written approval.",
  'Facility understands that payment timing is dependent on Master•Care and that "when SSC gets paid, Facility gets paid."',
  "A partial first or final month — move-in, move-out, or a rate change mid-month — is prorated by days.",
  "Notify SSC immediately of any hospitalization, discharge, move-out, or change in the resident's level of care. Each of these affects the payout.",
  "The bed remains under the SSC Bed Lease Agreement. The resident may not be discharged or transferred without notifying SSC first.",
  "A rate change takes effect only when a new SBA is signed and a new cover sheet is issued. Verbal changes are not honored.",
]);

export const SBA_SIGNATURE_HEADING = "Purpose of SBA Signature";
export const SBA_SIGNATURE_TEXT =
  "Your signature below confirms that the facility has reviewed and accepts the payment terms stated on this cover " +
  "sheet for this resident, effective on the date shown above. It acknowledges the amount the facility will receive " +
  "each month and who is responsible for the resident's portion. It is not an admission agreement, a change to the " +
  "underlying Bed Lease Agreement, or a guarantee of length of stay.";

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

// Layout is tuned so the whole sheet — summary, boilerplate and signature line —
// lands on ONE page. It is a cover sheet a home signs and faxes back; a stray
// second page carrying only the signature block is how those come back unsigned.
const MARGIN = 16;      // mm
const LINE = 5;         // mm between summary rows
const BODY_SIZE = 8.5;  // pt, narrative text
const BODY_LINE = 3.9;  // mm per wrapped narrative line

/**
 * Render the cover sheet. Pure: takes the model from buildSbaCoverSheetModel and
 * returns a jsPDF document (the caller decides whether to blob it, upload it, or
 * hand it to the browser).
 *
 * @param {object} model
 * @returns {import("jspdf").jsPDF}
 */
export function buildSbaCoverSheetPdf(model) {
  const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "letter" });
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const right = pageWidth - MARGIN;
  const contentWidth = pageWidth - MARGIN * 2;
  let y = MARGIN;

  // Start a new page when the next `needed` mm would run past the bottom margin.
  const ensure = (needed) => {
    if (y + needed > pageHeight - MARGIN) {
      pdf.addPage();
      y = MARGIN;
    }
  };

  const rule = (weight = 0.2, gapAfter = 3) => {
    pdf.setLineWidth(weight);
    pdf.line(MARGIN, y, right, y);
    y += gapAfter;
  };

  // Heading + wrapped body paragraphs (blank line = paragraph break).
  const section = (heading, body) => {
    ensure(14);
    pdf.setFont("helvetica", "bold").setFontSize(9.5);
    pdf.text(heading.toUpperCase(), MARGIN, y);
    y += 4.5;
    pdf.setFont("helvetica", "normal").setFontSize(BODY_SIZE);
    for (const para of String(body).split("\n\n")) {
      const lines = pdf.splitTextToSize(para, contentWidth);
      ensure(lines.length * BODY_LINE + 2);
      pdf.text(lines, MARGIN, y);
      y += lines.length * BODY_LINE + 2;
    }
    y += 1;
  };

  // Label on the left, amount right-aligned.
  const amountRow = (label, amount, { bold = false, indentNote = null } = {}) => {
    ensure(LINE + (indentNote ? 4 : 0));
    pdf.setFont("helvetica", bold ? "bold" : "normal").setFontSize(bold ? 10 : 9.5);
    pdf.text(label, MARGIN, y);
    pdf.text(amount, right, y, { align: "right" });
    y += LINE;
    if (indentNote) {
      pdf.setFont("helvetica", "italic").setFontSize(8);
      const lines = pdf.splitTextToSize(indentNote, contentWidth - 6);
      pdf.text(lines, MARGIN + 4, y);
      y += lines.length * 3.6 + 1.5;
    }
  };

  // ---- Header -------------------------------------------------------------
  pdf.setFont("helvetica", "bold").setFontSize(14);
  pdf.text("Sacramento Senior Care (SSC)", pageWidth / 2, y, { align: "center" });
  y += 6;
  pdf.setFontSize(11);
  pdf.text("Bed Lease Program — SBA Cover Sheet", pageWidth / 2, y, { align: "center" });
  y += 5;
  rule(0.5, 7);

  // ---- Who / when ---------------------------------------------------------
  const midX = MARGIN + contentWidth * 0.55;
  // Value sits just past the label's real rendered width, so a long label like
  // "Effective Date:" never collides with its own value.
  const field = (label, value, x) => {
    pdf.setFont("helvetica", "normal").setFontSize(9);
    const text = `${label}:`;
    const labelWidth = pdf.getTextWidth(text); // measured in the label's own font
    pdf.text(text, x, y);
    pdf.setFont("helvetica", "bold");
    pdf.text(String(value), x + labelWidth + 2, y);
  };
  field("Resident", model.residentName, MARGIN);
  field("Effective Date", formatDateLong(model.effectiveDate), midX);
  y += LINE;
  field("Facility", model.homeName, MARGIN);
  field("Arrangement", model.arrangementLabel, midX);
  y += LINE;
  field("Prepared", formatDateLong(model.preparedOn), midX);
  y += LINE + 2;

  // ---- Payment summary ----------------------------------------------------
  ensure(60);
  pdf.setFont("helvetica", "bold").setFontSize(10);
  pdf.text("PAYMENT SUMMARY", MARGIN, y);
  y += 2;
  rule(0.4, 5);

  if (model.mcPortion != null) amountRow("MasterCare Portion", money(model.mcPortion));
  if (model.residentPortion != null) amountRow("Resident Private Pay Portion", money(model.residentPortion));
  amountRow("Full Combined Rate (per SBA)", money(model.combined), { bold: true });
  y += 1;
  rule(0.2, 4);

  // No SSC-retention row here, in EITHER variant. What SSC withholds is internal
  // and must never appear on a sheet the facility reads.
  amountRow(
    model.previousRateIsDefault ? "Previous SSC Rate (standard bed-lease rate)" : "Previous SSC Rate",
    money(model.previousSscRate),
  );
  amountRow(`New SSC Rate (${model.sscRatePct}% of combined rate)`, money(model.newSscRate), { bold: true });
  amountRow(
    "Resident Monthly Contribution",
    money(model.residentPortion),
    {
      indentNote: model.isCharity
        ? "(Resident obligation; temporarily advanced by SSC if applicable)"
        : "(Resident obligation; paid by the resident directly to the facility)",
    },
  );
  y += 1;
  rule(0.4, 5);

  amountRow("TOTAL MONTHLY RESIDENT RATE (received by facility)", money(model.totalToFacility), { bold: true });
  rule(0.4, 4);

  pdf.setFont("helvetica", "italic").setFontSize(8);
  // States WHAT the facility receives and from WHOM — never when. "in a single
  // payment" is about how the two parts are bundled, not a payout schedule.
  const totalNote = model.isCharity
    ? `Paid to the facility by SSC in a single payment: New SSC Rate ${money(model.newSscRate)} + resident portion ${money(model.residentPortion)} advanced by SSC.`
    : `Of this, SSC pays the facility ${money(model.newSscRate)}; the resident pays ${money(model.residentPortion)} directly to the facility.`;
  const noteLines = pdf.splitTextToSize(totalNote, contentWidth);
  pdf.text(noteLines, MARGIN, y);
  y += noteLines.length * 3.6 + 5;

  // A charity sheet whose arithmetic does not match the payout SSC will actually
  // issue is a defect worth printing, not hiding.
  if (!model.reconciles) {
    pdf.setFont("helvetica", "bold").setFontSize(8);
    const warn = pdf.splitTextToSize(
      `NOTE: the figures on file total ${money(model.totalToFacility)} but the recorded monthly payout is ${money(model.storedMonthlyPayout)}. Confirm the rate record before sending this sheet.`,
      contentWidth,
    );
    ensure(warn.length * 3.6 + 4);
    pdf.text(warn, MARGIN, y);
    y += warn.length * 3.6 + 5;
  }

  // ---- Narrative ----------------------------------------------------------
  if (model.isCharity) {
    section(TEMPORARY_PRIVATE_PAY_ADVANCE_HEADING, temporaryPrivatePayAdvanceText(model));
  } else {
    section(RESIDENT_PORTION_HEADING, residentPortionDirectText(model));
  }

  ensure(14);
  pdf.setFont("helvetica", "bold").setFontSize(9.5);
  pdf.text(BED_LEASE_REMINDERS_HEADING.toUpperCase(), MARGIN, y);
  y += 4.5;
  pdf.setFont("helvetica", "normal").setFontSize(BODY_SIZE);
  for (const item of BED_LEASE_REMINDERS) {
    const lines = pdf.splitTextToSize(item, contentWidth - 5);
    ensure(lines.length * BODY_LINE + 1.5);
    pdf.text("•", MARGIN, y);
    pdf.text(lines, MARGIN + 5, y);
    y += lines.length * BODY_LINE + 1.5;
  }
  y += 2.5;

  section(SBA_SIGNATURE_HEADING, SBA_SIGNATURE_TEXT);

  // ---- Signature ----------------------------------------------------------
  ensure(14);
  y += 6;
  pdf.setFont("helvetica", "normal").setFontSize(10);
  const repLabel = "Facility Representative:";
  const dateLabel = "Date:";
  const dateLabelX = MARGIN + contentWidth * 0.66;
  pdf.text(repLabel, MARGIN, y);
  pdf.setLineWidth(0.3);
  pdf.line(MARGIN + pdf.getTextWidth(repLabel) + 2, y + 1, dateLabelX - 4, y + 1);
  pdf.text(dateLabel, dateLabelX, y);
  pdf.line(dateLabelX + pdf.getTextWidth(dateLabel) + 2, y + 1, right, y + 1);

  return pdf;
}

export default buildSbaCoverSheetPdf;
