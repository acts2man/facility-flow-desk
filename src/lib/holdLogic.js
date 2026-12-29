/**
 * Hold / Pause Billing Logic Engine
 * Single source of truth for billing behavior when a resident leaves.
 *
 * MASTERCARE RECUPERATIVE  — canonical: "mastercare_recuperative", pause_logic_type: "recuperative_rules"
 *   - First 24 hours billed normally
 *   - After 24 hours: $0
 *   - 48-hour hold notification email required
 *   - Discharge upload required on return
 *
 * MASTERCARE LONG TERM — canonical: "mastercare_long_term" or "mastercare_alft"
 *   - Days 1–15: 100% billing
 *   - Days 16–31: 50% billing
 *   - Day 32+: $0 billing
 *   - 48-hour hold notification email required
 *   - Discharge upload required on return
 *
 * HOSPITAL PAUSE — pause_logic_type "hospitalization_only" (A Voice for Seniors)
 *   - Hospital, ER or SNF only: the day they leave and the day they return are billed, full days between are $0
 *   - Any other reason for being out does not pause billing
 *   - No payer notification email. The bill itself is worked out in Postgres (public.hospital_unpaid_days).
 *
 * ALL OTHER PAYERS — track hold only, NO billing changes, NO emails
 */

import { laDateOf } from "@/lib/dateLA";

// Same three reasons as public.hospital_stays() in Postgres.
export const HOSPITAL_HOLD_REASONS = ["emergency_room", "admitted_hospital", "discharged_snf"];

export const HOLD_REASONS = [
  { value: "emergency_room",    label: "Emergency Room" },
  { value: "admitted_hospital", label: "Admitted to Hospital" },
  { value: "discharged_snf",    label: "Discharged to SNF" },
  { value: "awol_elopement",    label: "AWOL / Elopement" },
  { value: "signed_out_self",   label: "Signed Out by Self" },
  { value: "other",             label: "Other" },
];

export const HOLD_REASON_LABELS = Object.fromEntries(HOLD_REASONS.map(r => [r.value, r.label]));

/** Returns true only for MasterCare Recuperative payers */
export function isMasterCareRecuperative(payerCanonical, pauseLogicType) {
  const c = (payerCanonical || "").toLowerCase();
  return c === "mastercare_recuperative" || pauseLogicType === "recuperative_rules";
}

/** Returns true only for MasterCare Long Term payers */
export function isMasterCareLongTerm(payerCanonical, pauseLogicType) {
  const c = (payerCanonical || "").toLowerCase();
  return c === "mastercare_long_term" || c === "mastercare_alft" || pauseLogicType === "long_term_rules";
}

/** Returns true if any MasterCare hold notification / discharge logic applies */
export function requiresMasterCareNotification(payerCanonical, pauseLogicType) {
  return isMasterCareRecuperative(payerCanonical, pauseLogicType) || isMasterCareLongTerm(payerCanonical, pauseLogicType);
}

/**
 * Returns true if discharge document upload is required on return.
 * Required for MasterCare Recuperative only. Optional for MasterCare Long Term
 * and not needed for all other payers.
 */
export function requiresDischargeUpload(payerCanonical, pauseLogicType) {
  return isMasterCareRecuperative(payerCanonical, pauseLogicType);
}

/**
 * Compute days out (decimal) between holdStart and holdEnd (or now).
 */
export function computeDaysOut(holdStart, holdEnd) {
  const start = new Date(holdStart);
  const end = holdEnd ? new Date(holdEnd) : new Date();
  return Math.max(0, (end - start) / (1000 * 60 * 60 * 24));
}

/**
 * Billing Impact Preview — informational only, used in UI.
 *
 * IMPORTANT: daysOut=0 means "just being placed now" (preview for future).
 *            daysOut>0 means showing current/return state.
 */
export function computeHoldBillingImpact({ payerCanonical, pauseLogicType, holdStart, holdEnd, daysOut, holdReason }) {
  // ── MasterCare Recuperative ────────────────────────────────────────────────────────
  if (isMasterCareRecuperative(payerCanonical, pauseLogicType)) {
    if (daysOut <= 0) {
      return {
        shouldPauseBilling: false,
        impactNotes: "Departure day is billed at full rate. Return day is also billed. All calendar days in between are $0. MasterCare notification required at 48 hours.",
        billingTier: "pending",
        payerType: "recuperative",
        lines: [
          "Departure day: billed at full rate",
          "All calendar days in between: $0",
          "Return day: billed at full rate",
          "At 48 hours: MasterCare notification sent automatically",
        ],
      };
    }
    if (daysOut < 1) {
      return {
        shouldPauseBilling: false,
        impactNotes: `${(daysOut * 24).toFixed(1)} hours out — still on departure day, billing at full rate.`,
        billingTier: "full",
        payerType: "recuperative",
        lines: [
          `${(daysOut * 24).toFixed(1)} hours elapsed — departure day billed at full rate`,
          "Return day will also be billed; all calendar days in between will be $0",
        ],
      };
    }
    const middleDays = Math.max(0, Math.floor(daysOut) - 1);
    return {
      shouldPauseBilling: false,
      impactNotes: `${daysOut.toFixed(1)} day(s) out — departure day and return day billed; ${middleDays} calendar day(s) in between at $0 (MasterCare Recuperative).`,
      billingTier: "recuperative_adjusted",
      payerType: "recuperative",
      lines: [
        "Departure day: billed at full rate",
        `${middleDays} calendar day(s) away: $0`,
        "Return day: billed at full rate",
        daysOut >= 2 ? "⚠ MasterCare 48-hour notification has been triggered" : "MasterCare notification will trigger at 48 hours",
      ],
    };
  }

  // ── MasterCare Long Term ─────────────────────────────────────────────────────
  if (isMasterCareLongTerm(payerCanonical, pauseLogicType)) {
    const dayNum = Math.ceil(Math.max(1, daysOut));
    if (daysOut <= 0) {
      return {
        shouldPauseBilling: false,
        impactNotes: "MasterCare Long Term tiered billing applies during this absence.",
        billingTier: "full_100",
        payerType: "long_term",
        lines: [
          "Days 1–15: 100% billing",
          "Days 16–31: 50% billing",
          "Day 32+: $0 billing",
          "MasterCare notification required at 48 hours",
        ],
      };
    }
    if (daysOut <= 15) {
      return {
        shouldPauseBilling: false,
        impactNotes: `Day ${dayNum} out — billed at 100% rate (days 1–15, MasterCare Long Term).`,
        billingTier: "full_100",
        payerType: "long_term",
        lines: [
          `Day ${dayNum} of absence — 100% billing in effect`,
          "Rate reduces to 50% on day 16",
          daysOut >= 2 ? "⚠ MasterCare 48-hour notification has been triggered" : "MasterCare notification will trigger at 48 hours",
        ],
      };
    }
    if (daysOut <= 31) {
      return {
        shouldPauseBilling: false,
        impactNotes: `Day ${dayNum} out — billing reduced to 50% (days 16–31, MasterCare Long Term).`,
        billingTier: "half_50",
        payerType: "long_term",
        lines: [
          `Day ${dayNum} of absence — 50% billing in effect`,
          "Billing drops to $0 on day 32",
          "⚠ MasterCare 48-hour notification has been triggered",
        ],
      };
    }
    return {
      shouldPauseBilling: false,
      impactNotes: `Day ${dayNum} out — $0 billing (day 32+, MasterCare Long Term).`,
      billingTier: "zero",
      payerType: "long_term",
      lines: [
        `Day ${dayNum} of absence — $0 billing`,
        "Resident may be dropped from program",
        "⚠ MasterCare 48-hour notification has been triggered",
      ],
    };
  }

  // ── Hospital pause (A Voice for Seniors) ─────────────────────────────────────
  if (pauseLogicType === "hospitalization_only") {
    if (holdReason && !HOSPITAL_HOLD_REASONS.includes(holdReason)) {
      return {
        shouldPauseBilling: false,
        impactNotes: "This payer's billing pauses only for the ER, a hospital or a skilled nursing facility. Billing continues for this reason.",
        billingTier: "full",
        payerType: "hospital_pause",
        lines: ["Billing continues: this reason does not pause it"],
      };
    }
    return {
      shouldPauseBilling: false,
      impactNotes: "The day they leave and the day they return are billed. Full days in between are $0 on the next bill.",
      billingTier: "hospital_adjusted",
      payerType: "hospital_pause",
      lines: [
        "Day they leave: billed at full rate",
        "Full days away: $0",
        "Day they return: billed at full rate",
        "Mark them returned the same day, or the bill keeps treating them as away",
      ],
    };
  }

  // ── All other payers: track only, no billing changes ─────────────────────────
  return {
    shouldPauseBilling: false,
    impactNotes: "Hold tracked only. No billing changes or email notifications for this payer type.",
    billingTier: "full",
    payerType: "other",
    lines: ["Hold recorded for tracking purposes", "Billing continues unchanged", "No MasterCare notifications apply"],
  };
}

/**
 * INVOICE ADJUSTMENT ENGINE
 *
 * Given a billing period and a list of hold events for a resident+profile,
 * returns the prorated amount and adjustment notes for MasterCare payers.
 *
 * For all other payers: returns { adjustedAmount: baseAmount, notes: null, wasAdjusted: false }
 *
 * Uses exact timestamp arithmetic — no day-bucket approximations.
 */
export function computeInvoiceAdjustment({ baseAmount, periodStart, periodEnd, payerCanonical, pauseLogicType, holdEvents = [] }) {
  const isRecuperative = isMasterCareRecuperative(payerCanonical, pauseLogicType);
  const isLongTerm = isMasterCareLongTerm(payerCanonical, pauseLogicType);

  if (!isRecuperative && !isLongTerm) {
    return { adjustedAmount: baseAmount, notes: null, wasAdjusted: false, segments: [] };
  }

  const overlappingHolds = holdEvents.filter(h => {
    const hs = new Date(h.hold_start);
    const he = h.hold_end ? new Date(h.hold_end) : new Date();
    return hs < periodEnd && he > periodStart;
  });

  if (overlappingHolds.length === 0) {
    return { adjustedAmount: baseAmount, notes: null, wasAdjusted: false, segments: [] };
  }

  const periodMs = periodEnd - periodStart;
  const totalDaysInPeriod = periodMs / (1000 * 60 * 60 * 24);
  const dailyRate = baseAmount / totalDaysInPeriod;

  const holdIntervals = overlappingHolds.map(h => ({
    holdStart: new Date(Math.max(new Date(h.hold_start).getTime(), periodStart.getTime())),
    holdEnd: new Date(Math.min(h.hold_end ? new Date(h.hold_end).getTime() : Date.now(), periodEnd.getTime())),
    holdStartAbsolute: new Date(h.hold_start),
    event: h,
  }));

  if (isRecuperative) {
    return _computeRecuperativeAdjustment({ baseAmount, periodStart, periodEnd, dailyRate, holdIntervals });
  }
  return _computeLongTermAdjustment({ baseAmount, periodStart, periodEnd, dailyRate, holdIntervals });
}

function _computeRecuperativeAdjustment({ baseAmount, periodStart, periodEnd, dailyRate, holdIntervals }) {
  // Calendar-day arithmetic: departure day billed, return day billed, all days in between $0.
  // Matches recurringBillingRun.applyHoldAdjustment with holdAdjustmentType="recuperative_rules".
  function toDateStr(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${dd}`;
  }
  function fromDateStr(s) {
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  const totalDaysInPeriod = Math.round((periodEnd - periodStart) / 86400000);
  let billableDays = totalDaysInPeriod;
  const holdDescriptions = [];

  // periodEnd in computeInvoiceAdjustment is exclusive (start of day after last billable day)
  const periodStartStr = toDateStr(periodStart);
  const periodEndStr = toDateStr(new Date(periodEnd.getTime() - 86400000));

  for (const { event } of holdIntervals) {
    // Extract calendar date strings (date portion only) — same as recurringBillingRun
    const departureStr = event.hold_start.slice(0, 10);
    const returnStr = event.hold_end ? event.hold_end.slice(0, 10) : null;

    // Clip departure and return to period boundaries
    const clippedDepartureStr = departureStr < periodStartStr ? periodStartStr : departureStr;
    const clippedReturnStr = returnStr
      ? (returnStr > periodEndStr ? periodEndStr : returnStr)
      : periodEndStr;

    const clippedDeparture = fromDateStr(clippedDepartureStr);
    const clippedReturn = fromDateStr(clippedReturnStr);

    // Middle days: day after departure through day before return — these are $0.
    // If resident has not returned, there is no return day to preserve; bill $0 through period end.
    const middleStart = new Date(clippedDeparture.getTime() + 86400000);
    const middleEnd = returnStr
      ? new Date(clippedReturn.getTime() - 86400000)
      : clippedReturn;

    if (middleStart <= middleEnd) {
      const middleDays = Math.round((middleEnd - middleStart) / 86400000) + 1;
      billableDays -= Math.max(0, middleDays);
    }

    holdDescriptions.push(`${fmtDate(event.hold_start)} to ${event.hold_end ? fmtDate(event.hold_end) : "present"}`);
  }

  const adjustedDays = Math.max(0, billableDays);
  const adjustedAmount = Math.max(0, Math.round(dailyRate * adjustedDays * 100) / 100);
  const wasAdjusted = Math.abs(adjustedAmount - baseAmount) > 0.01;

  return {
    adjustedAmount,
    wasAdjusted,
    segments: [],
    notes: wasAdjusted
      ? `Resident was temporarily out of the home from ${holdDescriptions.join(", ")}. Billing adjusted per MasterCare Recuperative guidelines (departure day and return day are billed; all calendar days in between are $0).`
      : null,
  };
}

function _computeLongTermAdjustment({ baseAmount, periodStart, periodEnd, dailyRate, holdIntervals }) {
  const periodMs = periodEnd - periodStart;
  let adjustedMs = periodMs;

  const holdDescriptions = [];

  for (const { holdStart, holdEnd, holdStartAbsolute, event } of holdIntervals) {
    const tier1End = new Date(holdStartAbsolute.getTime() + 15 * 24 * 60 * 60 * 1000);
    const tier2End = new Date(holdStartAbsolute.getTime() + 31 * 24 * 60 * 60 * 1000);

    function segMs(a, b) {
      const s = Math.max(a.getTime(), holdStart.getTime());
      const e = Math.min(b.getTime(), holdEnd.getTime());
      return Math.max(0, e - s);
    }

    adjustedMs -= segMs(tier1End, tier2End) * 0.5; // days 15–31: deduct 50%
    adjustedMs -= segMs(tier2End, holdEnd) * 1.0;  // days 31+: deduct 100%

    holdDescriptions.push(`${fmtDate(event.hold_start)} to ${event.hold_end ? fmtDate(event.hold_end) : "present"}`);
  }

  const adjustedDays = Math.max(0, adjustedMs / (1000 * 60 * 60 * 24));
  const adjustedAmount = Math.max(0, Math.round(dailyRate * adjustedDays * 100) / 100);
  const wasAdjusted = Math.abs(adjustedAmount - baseAmount) > 0.01;

  return {
    adjustedAmount,
    wasAdjusted,
    segments: [],
    notes: wasAdjusted
      ? `Resident was temporarily out of the home from ${holdDescriptions.join(", ")}. Billing has been adjusted per MasterCare guidelines (reduced rate after day 15, $0 after day 31).`
      : null,
  };
}

function fmtDate(isoStr) {
  if (!isoStr) return "—";
  return new Date(isoStr).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}
/* ────────────────────────────────────────────────────────────────────────────
 * Hold date corrections
 *
 * Staff enter a hold after the fact, so hold_start is routinely wrong (Esther
 * entered 08/21 for a resident who actually went out 08/14). These helpers back
 * the "correct the dates" path in HoldEventDialog: validation that refuses a
 * bad value outright — never a silent clamp — and the audit entries appended to
 * hold_reason_history so the correction is attributable.
 *
 * This is a DATA-ENTRY correction only. Nothing here touches billing; the
 * billing engine re-derives from hold_start on its next run, which is the
 * intended behavior.
 * ──────────────────────────────────────────────────────────────────────────── */

/** Human labels for the audited date fields. */
export const HOLD_DATE_FIELD_LABELS = {
  hold_start: "Hold start",
  hold_end: "Return",
};

/** True when a history entry is a field correction rather than a reason change. */
export function isHoldFieldCorrection(entry) {
  return !!entry && typeof entry === "object" && !!entry.field;
}

/**
 * Validate corrected hold dates.
 *
 * @param {object}  args
 * @param {string}  args.holdStart  - required, any Date-parseable value
 * @param {string}  [args.holdEnd]  - optional; only present on a returned hold
 * @param {string}  [args.moveInDate] - resident.move_in_date, a 'YYYY-MM-DD' date
 * @param {Date}    [args.now]      - injectable clock for tests
 * @returns {{hold_start?: string, hold_end?: string}} field -> error message.
 *          Empty object means valid.
 */
export function validateHoldDates({ holdStart, holdEnd, moveInDate, now = new Date() }) {
  const errors = {};

  if (!holdStart) {
    errors.hold_start = "Hold start is required.";
    return errors;
  }

  const start = new Date(holdStart);
  if (Number.isNaN(start.getTime())) {
    errors.hold_start = "Hold start is not a valid date & time.";
    return errors;
  }

  if (start.getTime() > now.getTime()) {
    errors.hold_start = "Hold start cannot be in the future.";
  }

  // Compare Pacific CALENDAR days, not instants: move_in_date is a bare date,
  // so a hold starting any time on the move-in day is legitimate.
  if (!errors.hold_start && moveInDate) {
    const startDay = laDateOf(start);
    if (startDay && startDay < moveInDate) {
      errors.hold_start = `Hold start cannot be before the resident's move-in date (${moveInDate}).`;
    }
  }

  if (holdEnd) {
    const end = new Date(holdEnd);
    if (Number.isNaN(end.getTime())) {
      errors.hold_end = "Return date & time is not a valid date & time.";
    } else if (end.getTime() <= start.getTime()) {
      errors.hold_end = "Return date & time must be after the hold start.";
      if (!errors.hold_start) {
        errors.hold_start = "Hold start must be before the return date & time.";
      }
    }
  }

  return errors;
}

/**
 * Build the audit entries for a hold date correction.
 *
 * Returns one entry per field that actually changed — an unchanged field
 * produces nothing, so re-saving the dialog without touching the dates does not
 * pad the history. Callers APPEND these to the existing hold_reason_history;
 * existing entries are never rewritten.
 *
 * @param {object} args
 * @param {object} args.previous  - the hold event as currently stored
 * @param {object} args.next      - { hold_start, hold_end } as ISO strings (hold_end may be null)
 * @param {string} args.changedBy - current user email
 * @param {Date}   [args.now]     - injectable clock for tests
 * @returns {Array<{field: string, old_value: string|null, new_value: string|null, changed_by: string, changed_at: string}>}
 */
export function buildHoldDateAuditEntries({ previous = {}, next = {}, changedBy, now = new Date() }) {
  const changedAt = now.toISOString();
  const entries = [];

  for (const field of ["hold_start", "hold_end"]) {
    if (!(field in next)) continue;
    const oldIso = previous[field] ? new Date(previous[field]).toISOString() : null;
    const newIso = next[field] ? new Date(next[field]).toISOString() : null;
    if (oldIso === newIso) continue;
    entries.push({
      field,
      old_value: oldIso,
      new_value: newIso,
      changed_by: changedBy || "unknown",
      changed_at: changedAt,
    });
  }

  return entries;
}
