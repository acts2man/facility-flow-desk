/**
 * billingSegmentLogic.js
 * 
 * Derives billing segments from Assignment History.
 * Source of truth: Assignments determine facility/date ranges.
 * BillingProfiles are payer/rate config only.
 * 
 * Key functions:
 * - deriveBillingSegmentsFromAssignments: resident assignments → facility/date segments
 * - resolveHoldAdjustmentForSegment: hold events clipped to segment boundary → adjusted amount
 */

function toLocalDateStr(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}

function parseLocalDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d);
}

/**
 * deriveBillingSegmentsFromAssignments
 * 
 * Input: resident_id, billing period start/end
 * Output: [{facility_id, facility_name, period_start, period_end, days}, ...]
 * 
 * Segments are in chronological order, non-overlapping.
 * Each segment represents a continuous period in one facility.
 */
export async function deriveBillingSegmentsFromAssignments(base44, residentId, periodStart, periodEnd) {
  const assignments = await base44.asServiceRole.entities.Assignment.filter({
    resident_id: residentId,
    status: { $in: ["active", "completed"] },
  });

  if (assignments.length === 0) {
    return [];
  }

  // Sort by start_date
  assignments.sort((a, b) => new Date(a.start_date) - new Date(b.start_date));

  // Load facilities to get names
  const facilityIds = [...new Set(assignments.map(a => a.bed_id).filter(Boolean))];
  let beds = [];
  let rooms = [];
  let facilities = [];

  if (facilityIds.length > 0) {
    // Get beds first to find rooms
    beds = await base44.asServiceRole.entities.Bed.filter({ id: { $in: facilityIds } });
    const roomIds = [...new Set(beds.map(b => b.room_id).filter(Boolean))];
    if (roomIds.length > 0) {
      rooms = await base44.asServiceRole.entities.Room.filter({ id: { $in: roomIds } });
      const fIds = [...new Set(rooms.map(r => r.facility_id).filter(Boolean))];
      if (fIds.length > 0) {
        facilities = await base44.asServiceRole.entities.Facility.filter({ id: { $in: fIds } });
      }
    }
  }

  const bedMap = Object.fromEntries(beds.map(b => [b.id, b]));
  const roomMap = Object.fromEntries(rooms.map(r => [r.id, r]));
  const facilityMap = Object.fromEntries(facilities.map(f => [f.id, f]));

  const segments = [];
  const pStart = parseLocalDate(periodStart);
  const pEnd = parseLocalDate(periodEnd);

  for (const assignment of assignments) {
    const aStart = parseLocalDate(assignment.start_date);
    const aEnd = assignment.end_date ? parseLocalDate(assignment.end_date) : null;

    // Find overlap with billing period
    const segStart = new Date(Math.max(aStart.getTime(), pStart.getTime()));
    const segEnd = aEnd ? new Date(Math.min(aEnd.getTime(), pEnd.getTime())) : new Date(Math.min(new Date().getTime(), pEnd.getTime()));

    // Skip if no overlap
    if (segStart > segEnd) continue;

    // Get facility from bed → room → facility chain
    const bed = bedMap[assignment.bed_id];
    const room = bed ? roomMap[bed.room_id] : null;
    const facility = room ? facilityMap[room.facility_id] : null;

    const days = (segEnd - segStart) / (1000 * 60 * 60 * 24) + 1; // +1 because both dates inclusive

    segments.push({
      facility_id: facility?.id || "unknown",
      facility_name: facility?.name || "Unknown Facility",
      period_start: toLocalDateStr(segStart),
      period_end: toLocalDateStr(segEnd),
      days: Math.round(days * 100) / 100,
      assignment_id: assignment.id,
    });
  }

  return segments;
}

/**
 * resolveHoldAdjustmentForSegment
 * 
 * Input: segment {period_start, period_end}, holdEvents, payer_canonical, pauseLogicType
 * Output: {adjustedAmount, adjustedDays, reason}
 * 
 * Hold logic:
 * - MasterCare Recoup: first 24h billable, rest $0
 * - MasterCare Long Term: 100% days 0–15, 50% days 15–31, 0% after
 * - All others: 100% regardless of hold
 * 
 * Holds are clipped to segment boundaries.
 */
export function resolveHoldAdjustmentForSegment(segment, holdEvents, payer_canonical, pauseLogicType, dailyRate) {
  const canonical = (payer_canonical || "").toLowerCase();
  const isRecoup = canonical === "mastercare_recuperative" || pauseLogicType === "recoup_recuperative";
  const isLongTerm = canonical === "mastercare_alft" || canonical === "mastercare_long_term";

  const segStart = parseLocalDate(segment.period_start);
  const segEnd = parseLocalDate(segment.period_end);
  const baseAmount = dailyRate * segment.days;

  // Non-MasterCare: always 100%
  if (!isRecoup && !isLongTerm) {
    return {
      adjustedAmount: baseAmount,
      adjustedDays: segment.days,
      reason: null,
      wasAdjusted: false,
    };
  }

  // Find holds overlapping this segment
  const overlapping = (holdEvents || []).filter(h => {
    const hs = new Date(h.hold_start);
    const he = h.hold_end ? new Date(h.hold_end) : new Date();
    return hs <= segEnd && he >= segStart;
  });

  if (overlapping.length === 0) {
    return {
      adjustedAmount: baseAmount,
      adjustedDays: segment.days,
      reason: null,
      wasAdjusted: false,
    };
  }

  // Clip holds to segment boundaries
  const holdIntervals = overlapping.map(h => {
    const hs = new Date(h.hold_start);
    const he = h.hold_end ? new Date(h.hold_end) : new Date();
    return {
      holdStart: new Date(Math.max(hs.getTime(), segStart.getTime())),
      holdEnd: new Date(Math.min(he.getTime(), segEnd.getTime())),
      holdStartAbsolute: new Date(Math.max(hs.getTime(), segStart.getTime())), // origin of hold for tier calculation
    };
  });

  const billableMs = segment.days * 24 * 60 * 60 * 1000; // total segment ms

  // MasterCare Recoup: first 24h billable, rest $0
  if (isRecoup) {
    let deductMs = 0;
    for (const { holdStart, holdEnd, holdStartAbsolute } of holdIntervals) {
      const cutoff = new Date(holdStartAbsolute.getTime() + 24 * 60 * 60 * 1000);
      const unbillableStart = new Date(Math.max(cutoff.getTime(), holdStart.getTime()));
      if (unbillableStart < holdEnd) {
        deductMs += holdEnd - unbillableStart;
      }
    }
    const adjustedMs = Math.max(0, billableMs - deductMs);
    const adjustedDays = Math.round((adjustedMs / (1000 * 60 * 60 * 24)) * 100) / 100;
    const adjustedAmount = Math.round(dailyRate * adjustedDays * 100) / 100;
    const holdDesc = overlapping.map(h => `${h.hold_reason || "hold"}`).join(", ");
    return {
      adjustedAmount,
      adjustedDays,
      reason: `MasterCare Recoup: held ${holdDesc} — first 24h billable, remainder $0`,
      wasAdjusted: Math.abs(adjustedAmount - baseAmount) > 0.01,
    };
  }

  // MasterCare Long Term: 100% days 0–15, 50% days 15–31, 0% after
  if (isLongTerm) {
    let adjustedMs = billableMs;
    for (const { holdStart, holdEnd, holdStartAbsolute } of holdIntervals) {
      const tier1End = new Date(holdStartAbsolute.getTime() + 15 * 24 * 60 * 60 * 1000);
      const tier2End = new Date(holdStartAbsolute.getTime() + 31 * 24 * 60 * 60 * 1000);

      function segMs(a, b) {
        const s = Math.max(a.getTime(), holdStart.getTime());
        const e = Math.min(b.getTime(), holdEnd.getTime());
        return Math.max(0, e - s);
      }

      adjustedMs -= segMs(tier1End, tier2End) * 0.5;
      adjustedMs -= segMs(tier2End, holdEnd) * 1.0;
    }
    const adjustedDays = Math.round((Math.max(0, adjustedMs / (1000 * 60 * 60 * 24))) * 100) / 100;
    const adjustedAmount = Math.round(dailyRate * adjustedDays * 100) / 100;
    const holdDesc = overlapping.map(h => `${h.hold_reason || "hold"}`).join(", ");
    return {
      adjustedAmount,
      adjustedDays,
      reason: `MasterCare Long Term: held ${holdDesc} — 100% days 0–15, 50% days 15–31, $0 after`,
      wasAdjusted: Math.abs(adjustedAmount - baseAmount) > 0.01,
    };
  }

  return {
    adjustedAmount: baseAmount,
    adjustedDays: segment.days,
    reason: null,
    wasAdjusted: false,
  };
}

/**
 * Utility: format hold period for display
 */
export function formatHoldPeriod(hold) {
  const start = new Date(hold.hold_start).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const end = hold.hold_end ? new Date(hold.hold_end).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "present";
  return `${start} – ${end}`;
}