// SSC Bed Lease Program — SBA Cover Sheet.
//
// The cover sheet is the one-page summary SSC hands the leased home after a
// resident is wrapped: it states the new SSC rate the home receives, the total
// monthly resident rate, and who is responsible for the resident's private-pay
// portion. The home signs the attached SBA.
//
// It is FACILITY-FACING, which sets hard rules on what may appear on it. The
// sheet NEVER prints "Charity", "LOA", "non-charity", or any percentage — the
// variant is chosen internally by the `loa` flag only. New SSC Rate prints as a
// dollar amount, never as a share of the combined rate. See the boilerplate
// section below for the two verbatim templates this module reproduces.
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

/** Money for the sheet — "$4,500", or "$4,512.50" when there are cents. */
export function money(n) {
  if (n == null || !Number.isFinite(Number(n))) return "—";
  const v = round2(n);
  const hasCents = Math.round(v * 100) % 100 !== 0;
  return v.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: hasCents ? 2 : 0,
    maximumFractionDigits: 2,
  });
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

// Whether a rate is charity (LOA) vs non-charity. Internal only — the sheet
// never prints which one it is.
function isCharityRate(rate) {
  return rate?.loa === true || rate?.payout_model === "wrapped_loa";
}

// Message shown (and returned as `model.error`) when a rate is missing
// mc_portion or pp_portion. That combination is the marker for a
// management-approved NEGOTIATED rate (e.g. Laura Scott: $7,000 SSC + $500
// resident on a $7,500/mo rate to Gian) — never a hint to fall back to the
// standard 60/40 or 70/30 wrap formula. The formula would invent a resident
// obligation that was never agreed to. The only way to generate a sheet for a
// negotiated rate is the special-rate override, which prints exactly what was
// entered — never a percentage of the combined rate.
export const NEGOTIATED_RATE_OVERRIDE_MESSAGE =
  "This resident has a negotiated rate. Enter the New SSC Rate and Resident Contribution " +
  "using the special-rate override before generating.";

/**
 * Everything the cover sheet prints, derived from one wrapped rate row.
 *
 * @param {object}  args.rate          the active wrapped bed_lease_payout_rate row
 * @param {object=} args.previousRate  the segment before it (null → $4,500 default)
 * @param {string}  args.residentName  resolved by the caller (discharged residents included)
 * @param {string}  args.homeName      leased home, "#NN " prefix already stripped
 * @param {string=} args.preparedOn    YYYY-MM-DD; defaults to today in Pacific time
 * @param {object=} args.override      { newSscRate, residentPortion } from the special-rate
 *                                      override dialog. REQUIRED when the rate's mc_portion
 *                                      or pp_portion is null (a negotiated rate). Printed
 *                                      verbatim — never derived from a percentage.
 * @returns {object} model, or `{ error }` when the rate carries no usable figures, needs
 *   the override, or fails the SSC + Resident = Total = monthly_payout QA check
 */
export function buildSbaCoverSheetModel({ rate, previousRate = null, residentName, homeName, preparedOn = null, override = null }) {
  if (!rate) return { error: "This resident has no active wrapped payout rate to build a cover sheet from." };

  const isCharity = isCharityRate(rate);
  const storedMonthly = Number(rate.monthly_payout);

  let newSscRate;
  let residentPortion;

  if (override) {
    // Special-rate override: print exactly what was entered. Never combined_rate × any
    // percentage, and never derived by subtracting one figure from the total.
    const enteredSsc = Number(override.newSscRate);
    const enteredResident = Number(override.residentPortion);
    if (!Number.isFinite(enteredSsc) || !Number.isFinite(enteredResident)) {
      return { error: "Enter both the New SSC Rate and the Resident Contribution to use the special-rate override." };
    }
    newSscRate = round2(enteredSsc);
    residentPortion = round2(enteredResident);
  } else {
    // mc_portion or pp_portion missing is the marker for a negotiated rate. Block —
    // do NOT fall back to combined_rate × 0.6/0.7, and do NOT derive the resident
    // portion by subtracting from monthly_payout.
    if (rate.mc_portion == null || rate.pp_portion == null) {
      return { error: NEGOTIATED_RATE_OVERRIDE_MESSAGE, negotiatedRateRequiresOverride: true };
    }
    const mc = Number(rate.mc_portion);
    const pp = Number(rate.pp_portion);
    const combined = mc + pp;
    if (!Number.isFinite(combined) || combined <= 0) {
      return { error: "This wrapped rate has no combined SBA rate on file, so the cover-sheet math cannot be shown. Add the MC and resident portions to the rate first." };
    }
    // The share of the combined rate that SSC PAYS. SSC's retention (the
    // complement) is internal and is deliberately NOT modelled or printed — this
    // sheet is facility-facing. This is the standard wrap formula only — it never
    // runs for a negotiated rate, which is blocked above.
    newSscRate = round2(combined * (isCharity ? 0.6 : 0.7));
    residentPortion = round2(pp);
  }

  // What the home receives in total: SSC's payment plus the resident portion.
  const totalToFacility = round2(newSscRate + residentPortion);

  // QA check: (New SSC Rate + Resident Contribution) must equal the Total shown
  // (true by construction above), AND the figure SSC is actually on the hook for
  // must equal the rate's stored monthly_payout. On a charity wrap or a negotiated
  // override, SSC remits both parts, so that figure is the full total. On a
  // standard non-charity wrap the resident pays the facility directly and
  // monthly_payout is SSC's remittance alone, so that figure is New SSC Rate only
  // — matching the non-charity math this module has always used (see header).
  // Refuse to generate on any mismatch rather than print figures that don't reconcile.
  const sscRemittance = override || isCharity ? totalToFacility : newSscRate;
  if (!Number.isFinite(storedMonthly) || round2(sscRemittance) !== round2(storedMonthly)) {
    return {
      error:
        `QA check failed: New SSC Rate (${money(newSscRate)}) + Resident Contribution (${money(residentPortion)}) ` +
        `= ${money(totalToFacility)}, which does not match this rate's stored monthly payout (${money(storedMonthly)}). ` +
        "Refusing to generate.",
    };
  }

  // Previous SSC Rate is the immediately-prior rate segment's monthly_payout,
  // falling back to the standard $4,500 bed-lease rate only when the resident
  // has no earlier segment on file.
  const previousSscRate =
    previousRate && Number.isFinite(Number(previousRate.monthly_payout))
      ? round2(Number(previousRate.monthly_payout))
      : DEFAULT_PREVIOUS_SSC_RATE;

  return {
    residentName: residentName || "—",
    homeName: homeName || "—",
    isCharity,
    effectiveDate: rate.effective_start || null,
    preparedOn: preparedOn || todayLA(),
    residentPortion,
    newSscRate,
    previousSscRate,
    previousRateIsDefault: !previousRate,
    totalToFacility,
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
// Reproduces the two real SBA cover-sheet templates (WITH-LOA / charity, and
// NO-LOA / non-charity) VERBATIM. This is the only copy of the prose — edit it
// HERE, and mind the standing rules:
//
//   1. The sheet NEVER prints "Charity", "LOA", "non-charity", or any
//      percentage. The variant is chosen internally by the loa flag only.
//   2. NO SSC-retention figure. What SSC withholds from the combined rate is
//      internal; New SSC Rate prints as a dollar amount only.
//   3. NO payout-schedule language. The Master•Care reminder is the only
//      payment-timing statement allowed — payment timing genuinely depends on
//      Master•Care, so promising a schedule would commit SSC to something it
//      does not control.
//   4. Exactly the four Important Bed Lease Reminders and three Purpose of SBA
//      Signature bullets below — no more.
// ---------------------------------------------------------------------------

// Payment-summary section labels.
export const PAYMENT_SUMMARY_HEADING = "Payment Summary (Bed Lease Structure)";
export const SSC_PAYMENT_SUBHEADING = "SSC Payment to Facility";
export const PRIVATE_PAY_SUBHEADING = "Resident's Private Pay Responsibility";

// The note printed directly under the Resident Monthly Contribution line.
// Charity: a parenthetical under the contribution. Non-charity: a second bullet.
export const PRIVATE_PAY_NOTE_CHARITY = "(Resident obligation; temporarily advanced by SSC if applicable)";
export const PRIVATE_PAY_NOTE_NON_CHARITY =
  "Facility is solely responsible for billing, collecting, tracking, and enforcing payment of the Resident's " +
  "private pay portion directly from the Resident or Responsible Party, in accordance with law and the Facility's " +
  "Admission Agreement. Sacramento Senior Care has no responsibility or involvement in the collection, enforcement, " +
  "or administration of Resident private pay amounts and makes no guarantees regarding payment of any private pay portion.";

// Charity/LOA only — SSC may front the resident's portion as part of its own
// payment cycle. Omitted entirely on a non-charity sheet.
export const TEMPORARY_PRIVATE_PAY_ADVANCE_HEADING = "Temporary Private Pay Advance (No Separate or Accelerated Payment)";
export const TEMPORARY_PRIVATE_PAY_ADVANCE_TEXT =
  "In limited circumstances and at SSC's sole discretion, SSC may temporarily advance the Resident's private pay " +
  "portion only as part of SSC's regular payment cycle, and subject to the same payment conditions, timing, and " +
  "contingencies that apply to SSC's payment to Facility. SSC will not pay the Resident's private pay portion " +
  "separately, in advance, or on an accelerated basis. This temporary advance will cease immediately upon " +
  "establishment of proof of income. The Facility remains solely responsible for billing and collecting the " +
  "Resident's private pay portion thereafter, and no ongoing obligation is created for SSC. Any failure by the " +
  "Resident or Responsible Party to pay the private pay portion does not relieve the Facility of its obligations " +
  "under the Bed Lease Agreement and does not create any payment obligation for SSC.";

export const BED_LEASE_REMINDERS_HEADING = "Important Bed Lease Reminders";
export const BED_LEASE_REMINDERS_INTRO = "By signing the attached SBA, Facility acknowledges and agrees that:";
// PAYMENT TIMING: the Master•Care reminder below is the ONLY payment-timing
// language allowed on this sheet. Exactly these four bullets — no others.
export const BED_LEASE_REMINDERS = Object.freeze([
  "SSC is the sole billing entity with Master•Care for this resident.",
  "Facility will not bill Master•Care directly for any portion of care related to this resident.",
  'Facility understands that payment timing is dependent on Master•Care and that "when SSC gets paid, Facility gets paid."',
  "The SBA reflects Master•Care authorization only and does not change the payment structure outlined in the Bed Lease Agreement between SSC and Facility.",
]);

export const SBA_SIGNATURE_HEADING = "Purpose of SBA Signature";
export const SBA_SIGNATURE_INTRO = "Facility's signature on the SBA is required by Master•Care to confirm:";
// Exactly these three bullets — no others.
export const SBA_SIGNATURE_BULLETS = Object.freeze([
  "The Resident is physically housed at the Facility, and",
  "The Facility agrees to provide care consistent with RCFE licensing requirements.",
  "The SBA does not establish a direct payment relationship between Facility and Master•Care for Bed Lease residents.",
]);

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

// Layout is tuned so the whole sheet lands on ONE page. It is a cover sheet a
// home signs and faxes back; a stray second page carrying only the signature
// block is how those come back unsigned.
const MARGIN = 16;      // mm
const LINE = 5;         // mm between rows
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

  // A bold section heading.
  const heading = (text) => {
    ensure(10);
    pdf.setFont("helvetica", "bold").setFontSize(10);
    pdf.text(text, MARGIN, y);
    y += 5;
  };

  // A single wrapped paragraph of body text.
  const paragraph = (text, { size = BODY_SIZE, style = "normal", indent = 0 } = {}) => {
    pdf.setFont("helvetica", style).setFontSize(size);
    const lines = pdf.splitTextToSize(String(text), contentWidth - indent);
    ensure(lines.length * BODY_LINE + 1.5);
    pdf.text(lines, MARGIN + indent, y);
    y += lines.length * BODY_LINE + 1.5;
  };

  // A "• item" bullet, wrapped and hung under the marker.
  const bullet = (text, { size = BODY_SIZE, style = "normal" } = {}) => {
    pdf.setFont("helvetica", style).setFontSize(size);
    const lines = pdf.splitTextToSize(String(text), contentWidth - 5);
    ensure(lines.length * BODY_LINE + 1.5);
    pdf.text("•", MARGIN, y);
    pdf.text(lines, MARGIN + 5, y);
    y += lines.length * BODY_LINE + 1.5;
  };

  // ---- Header -------------------------------------------------------------
  pdf.setFont("helvetica", "bold").setFontSize(14);
  pdf.text("Sacramento Senior Care (SSC)", pageWidth / 2, y, { align: "center" });
  y += 6;
  pdf.setFont("helvetica", "normal").setFontSize(11);
  pdf.text("Bed Lease Program — SBA Cover Sheet", pageWidth / 2, y, { align: "center" });
  y += 5;
  rule(0.5, 6);

  // ---- Parties (Resident Name left, Facility right) -----------------------
  const field = (label, value, x) => {
    pdf.setFont("helvetica", "normal").setFontSize(9.5);
    const text = `${label}: `;
    pdf.text(text, x, y);
    const labelWidth = pdf.getTextWidth(text);
    pdf.setFont("helvetica", "bold");
    pdf.text(String(value ?? "—"), x + labelWidth, y);
  };
  field("Resident Name", model.residentName, MARGIN);
  field("Facility", model.homeName, MARGIN + contentWidth * 0.55);
  y += LINE + 2;

  // ---- Payment Summary ----------------------------------------------------
  heading(PAYMENT_SUMMARY_HEADING);

  pdf.setFont("helvetica", "bold").setFontSize(9.5);
  pdf.text(SSC_PAYMENT_SUBHEADING, MARGIN, y);
  y += 4.5;
  bullet(`Previous SSC Rate: ${money(model.previousSscRate)} / month`);
  bullet(`New SSC Rate: ${money(model.newSscRate)} / month`);
  bullet(`Effective Date of New Rate: ${formatDateLong(model.effectiveDate)}`);
  y += 1.5;

  paragraph(
    `Total Monthly Resident Rate (SSC Portion + Resident Contribution): ${money(model.totalToFacility)}`,
    { size: 9.5, style: "bold" },
  );
  y += 1.5;

  pdf.setFont("helvetica", "bold").setFontSize(9.5);
  pdf.text(PRIVATE_PAY_SUBHEADING, MARGIN, y);
  y += 4.5;
  bullet(`Resident Monthly Contribution: ${money(model.residentPortion)} / month`);
  if (model.isCharity) {
    paragraph(PRIVATE_PAY_NOTE_CHARITY, { size: 8, style: "italic", indent: 5 });
  } else {
    bullet(PRIVATE_PAY_NOTE_NON_CHARITY);
  }
  y += 3;

  // ---- Temporary Private Pay Advance (charity only) -----------------------
  if (model.isCharity) {
    heading(TEMPORARY_PRIVATE_PAY_ADVANCE_HEADING);
    paragraph(TEMPORARY_PRIVATE_PAY_ADVANCE_TEXT);
    y += 3;
  }

  // ---- Important Bed Lease Reminders --------------------------------------
  heading(BED_LEASE_REMINDERS_HEADING);
  paragraph(BED_LEASE_REMINDERS_INTRO);
  for (const item of BED_LEASE_REMINDERS) bullet(item);
  y += 3;

  // ---- Purpose of SBA Signature -------------------------------------------
  heading(SBA_SIGNATURE_HEADING);
  paragraph(SBA_SIGNATURE_INTRO);
  for (const item of SBA_SIGNATURE_BULLETS) bullet(item);
  y += 6;

  // ---- Signature ----------------------------------------------------------
  ensure(14);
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
