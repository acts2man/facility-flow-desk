/**
 * simulateRecurringBilling (PHASE 1 - NEW SEGMENT-BASED LOGIC)
 * 
 * Simulates recurring invoice generation using Assignment-driven billing segments.
 * Shows detailed per-facility, per-payer breakdown WITHOUT creating invoices.
 * 
 * Output for each segment:
 * - facility, period_start, period_end
 * - payer, rate_type, rate_amount
 * - base_amount, hold_adjustment, final_amount
 * - hold_reason (if adjusted)
 */
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

const MASTERCARE_CANONICALS = ["mastercare_recuperative", "mastercare_alft", "mastercare_long_term"];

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
 * PHASE 1: Assignment-Driven Billing Segments
 * 
 * RULE: Transfer Date = Last Day in Old Facility
 * Ensures:
 * - No gaps
 * - No overlaps
 * - Day counts match calendar math exactly
 * - All dates are INCLUSIVE
 */
async function deriveBillingSegmentsFromAssignments(base44, residentId, periodStart, periodEnd, residentData) {
  const pStart = parseLocalDate(periodStart);
  const pEnd = parseLocalDate(periodEnd);

  const assignments = await base44.asServiceRole.entities.Assignment.filter({
    resident_id: residentId,
    status: { $in: ["active", "completed"] },
  });

  const activeFacilityId = residentData?.assigned_facility_id;

  // Load beds, rooms, facilities
  const bedIds = [...new Set(assignments.map(a => a.bed_id).filter(Boolean))];
  const beds = bedIds.length > 0 ? await base44.asServiceRole.entities.Bed.filter({ id: { $in: bedIds } }) : [];
  const roomIds = [...new Set(beds.map(b => b.room_id).filter(Boolean))];
  const rooms = roomIds.length > 0 ? await base44.asServiceRole.entities.Room.filter({ id: { $in: roomIds } }) : [];
  const facilityIds = [...new Set(rooms.map(r => r.facility_id).filter(Boolean))];
  const facilities = facilityIds.length > 0 ? await base44.asServiceRole.entities.Facility.filter({ id: { $in: facilityIds } }) : [];

  const bedMap = Object.fromEntries(beds.map(b => [b.id, b]));
  const roomMap = Object.fromEntries(rooms.map(r => [r.id, r]));
  const facilityMap = Object.fromEntries(facilities.map(f => [f.id, f]));

  const segments = [];
  assignments.sort((a, b) => new Date(a.start_date) - new Date(b.start_date));

  // Helper: calculate days between two dates (inclusive both ends)
  function daysBetweenInclusive(start, end) {
    return Math.floor((end - start) / (1000 * 60 * 60 * 24)) + 1;
  }

  let currentDate = new Date(pStart); // Inclusive start

  for (const assignment of assignments) {
    const aStart = parseLocalDate(assignment.start_date);
    const aEnd = assignment.end_date ? parseLocalDate(assignment.end_date) : null; // INCLUSIVE end

    // If gap between current and this assignment, fill with active facility
    if (currentDate < aStart) {
      const gapEndDate = new Date(aStart.getTime() - 1000 * 60 * 60 * 24); // Day before assignment starts
      if (currentDate <= gapEndDate) {
        const activeFacility = facilityMap[activeFacilityId] || { id: activeFacilityId, name: "Active Facility" };
        const gapDays = daysBetweenInclusive(currentDate, gapEndDate);
        segments.push({
          facility_id: activeFacility.id || "unknown",
          facility_name: activeFacility.name || "Unknown Facility",
          period_start: toLocalDateStr(currentDate),
          period_end: toLocalDateStr(gapEndDate),
          days: gapDays,
          assignment_id: null,
          is_gap_fill: true,
        });
        currentDate = new Date(aStart);
      }
    }

    // Add assignment segment (transfer_date = last day in old facility)
    const segStart = new Date(Math.max(aStart.getTime(), currentDate.getTime()));
    const segEnd = aEnd ? new Date(Math.min(aEnd.getTime(), pEnd.getTime())) : pEnd;

    if (segStart <= segEnd) {
      const bed = bedMap[assignment.bed_id];
      const room = bed ? roomMap[bed.room_id] : null;
      const facility = room ? facilityMap[room.facility_id] : null;

      const days = daysBetweenInclusive(segStart, segEnd);
      segments.push({
        facility_id: facility?.id || "unknown",
        facility_name: facility?.name || "Unknown Facility",
        period_start: toLocalDateStr(segStart),
        period_end: toLocalDateStr(segEnd),
        days: days,
        assignment_id: assignment.id,
        is_gap_fill: false,
      });
      // Next segment starts the day after this assignment ends
      currentDate = new Date(segEnd.getTime() + 1000 * 60 * 60 * 24);
    }
  }

  // Fill remaining days at end of billing period
  if (currentDate <= pEnd) {
    const activeFacility = facilityMap[activeFacilityId] || { id: activeFacilityId, name: "Active Facility" };
    const remainingDays = daysBetweenInclusive(currentDate, pEnd);
    segments.push({
      facility_id: activeFacility.id || "unknown",
      facility_name: activeFacility.name || "Unknown Facility",
      period_start: toLocalDateStr(currentDate),
      period_end: toLocalDateStr(pEnd),
      days: remainingDays,
      assignment_id: null,
      is_gap_fill: true,
    });
  }

  return segments;
}

/**
 * resolveHoldAdjustmentForSegment
 * Clips hold logic to segment boundaries and calculates adjusted amount.
 */
function resolveHoldAdjustmentForSegment(segment, holdEvents, payer_canonical, pauseLogicType, dailyRate) {
  const canonical = (payer_canonical || "").toLowerCase();
  const isRecoup = canonical === "mastercare_recuperative" || pauseLogicType === "recuperative_rules" || pauseLogicType === "recoup_recuperative";
  const isLongTerm = canonical === "mastercare_alft" || canonical === "mastercare_long_term" || pauseLogicType === "long_term_rules";

  const segStart = parseLocalDate(segment.period_start);
  // Use exclusive end-of-day: period_end is an inclusive date, so add 1 day to capture full last day
  // e.g. period_end="2026-04-12" → segEnd = Apr 13 00:00 UTC, so Apr 12 23:28 UTC is within the segment
  const segEnd = new Date(parseLocalDate(segment.period_end).getTime() + 24 * 60 * 60 * 1000);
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

  // Find holds overlapping this segment (strict overlap: hold starts before exclusive end AND ends after period start)
  const overlapping = (holdEvents || []).filter(h => {
    const hs = new Date(h.hold_start);
    const he = h.hold_end ? new Date(h.hold_end) : new Date();
    return hs < segEnd && he > segStart;
  });

  if (overlapping.length === 0) {
    return {
      adjustedAmount: baseAmount,
      adjustedDays: segment.days,
      reason: null,
      wasAdjusted: false,
    };
  }

  // Clip holds to segment
  const holdIntervals = overlapping.map(h => {
    const hs = new Date(h.hold_start);
    const he = h.hold_end ? new Date(h.hold_end) : new Date();
    return {
      holdStart: new Date(Math.max(hs.getTime(), segStart.getTime())),
      holdEnd: new Date(Math.min(he.getTime(), segEnd.getTime())),
      holdStartAbsolute: hs,
    };
  });

  const billableMs = segment.days * 24 * 60 * 60 * 1000;

  // MasterCare Recoup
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
      reason: `MasterCare Recoup: ${holdDesc} — first 24h billable, remainder $0`,
      wasAdjusted: Math.abs(adjustedAmount - baseAmount) > 0.01,
    };
  }

  // MasterCare Long Term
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
      reason: `MasterCare Long Term: ${holdDesc} — 100% days 0–15, 50% days 15–31, $0 after`,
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
 * For simulation, derive a "billing window" around the simulation date.
 * simulation_date is always treated as a local PT date string (YYYY-MM-DD).
 * No UTC conversion needed — purely string-based calendar math.
 */
function getBillingWindowForSimulation(simulationDate, periodStart, periodEnd) {
  // If explicit overrides provided, use them directly
  if (periodStart && periodEnd) {
    return { windowStart: periodStart, windowEnd: periodEnd };
  }
  // Default: full calendar month containing simulationDate
  const [y, m] = simulationDate.split('-').map(Number);
  const lastDay = new Date(y, m, 0).getDate();
  return {
    windowStart: `${y}-${String(m).padStart(2, '0')}-01`,
    windowEnd: `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
  };
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json();
    const { resident_id, simulation_date, period_start, period_end } = body;

    if (!resident_id || !simulation_date) {
      return Response.json({ error: 'resident_id and simulation_date required' }, { status: 400 });
    }

    // Fetch resident
    let resident;
    try {
      resident = await base44.entities.Resident.filter({ id: resident_id });
    } catch (err) {
      return Response.json({ error: 'Resident not found' }, { status: 404 });
    }
    if (!resident || resident.length === 0) {
      return Response.json({ error: 'Resident not found' }, { status: 404 });
    }
    const residentData = resident[0];

    // Fetch active billing profiles
    const billingProfiles = await base44.entities.BillingProfile.filter({
      resident_id,
      recurring_enabled: true,
      status: "active",
      billing_active: true,
    });

    if (billingProfiles.length === 0) {
      return Response.json({ generated: [], skipped: [{ reason: "No active recurring billing profiles" }] });
    }

    // Fetch dependencies
    const [payerAliases, facilities, allHolds] = await Promise.all([
      base44.entities.PayerAlias.list(),
      base44.entities.Facility.list(),
      base44.entities.ResidentHoldEvent.filter({ resident_id, status: { $in: ["active", "returned"] } }),
    ]);

    const facilityMap = Object.fromEntries(facilities.map(f => [f.id, f]));
    const { windowStart, windowEnd } = getBillingWindowForSimulation(simulation_date, period_start, period_end);



    // PHASE 1: Derive assignment segments for the billing window
    // CORRECTED: Pass full billing period + resident data to cover entire period
    const assignmentSegments = await deriveBillingSegmentsFromAssignments(
      base44,
      resident_id,
      windowStart,
      windowEnd,
      residentData
    );



    // Process each billing profile against each assignment segment
    const generated = [];
    const skipped = [];

    for (const profile of billingProfiles) {
      const alias = profile.payer_alias_id
        ? payerAliases.find(a => a.id === profile.payer_alias_id)
        : null;

      if (!alias) {
        skipped.push({
          profile_id: profile.id,
          payer_name: profile.payer_name,
          reason: `No payer alias found`,
        });
        continue;
      }

      const canonical = (alias.canonical || "").toLowerCase();
      const dailyRate = profile.rate_type === 'daily'
        ? profile.rate_amount
        : (profile.rate_amount / 30);

      // Generate invoice per segment
      for (const segment of assignmentSegments) {
        // Base amount: prorate rate across segment days (whether daily or monthly rate)
        const baseAmount = Math.round(dailyRate * segment.days * 100) / 100;

        // Hold adjustment (clipped to segment)
        const holdAdjustment = resolveHoldAdjustmentForSegment(
          segment,
          allHolds,
          canonical,
          alias.pause_logic_type,
          dailyRate
        );

        const invoice = {
          resident_id,
          resident_name: `${residentData.first_name} ${residentData.last_name}`,
          facility_id: segment.facility_id,
          facility_name: segment.facility_name,
          payer_name: alias.alias || profile.payer_name,
          payer_type: alias.canonical || profile.payer_type,
          period_start: segment.period_start,
          period_end: segment.period_end,
          total_days: segment.days,
          rate_type: profile.rate_type,
          rate_amount: profile.rate_amount,
          base_amount: baseAmount,
          billable_days: holdAdjustment.adjustedDays,
          hold_adjustment: Math.round((baseAmount - holdAdjustment.adjustedAmount) * 100) / 100,
          final_amount: holdAdjustment.adjustedAmount,
          hold_reason: holdAdjustment.reason,
          was_adjusted: holdAdjustment.wasAdjusted,
        };

        generated.push(invoice);
      }
    }



    return Response.json({
      resident: {
        id: residentData.id,
        name: `${residentData.first_name} ${residentData.last_name}`,
        status: residentData.status,
      },
      billing_window: { start: windowStart, end: windowEnd },
      assignment_segments: assignmentSegments,
      holds: allHolds.map(h => ({
        id: h.id,
        reason: h.hold_reason,
        start: h.hold_start,
        end: h.hold_end || null,
      })),
      generated,
      skipped,
    });

  } catch (error) {
    console.error("[simulateRecurringBilling] Error:", error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});