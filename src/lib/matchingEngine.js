/**
 * Resident Matching Engine — pure scoring logic
 * No state, no API calls — takes live data, returns ranked results.
 */

// Build per-facility summary objects shaped exactly for scoreResident()'s
// `facilitySummaries` arg. Extracted from src/pages/FacilityMatching.jsx
// in Phase 5 so the mobile lead detail can reuse it via useFacilityMatching().
export function buildFacilitySummaries({ facilities, rooms, beds, activeAssignments }) {
  const assignmentByBed = Object.fromEntries(activeAssignments.map(a => [a.bed_id, a]));

  return facilities.map(facility => {
    const facilityRooms = rooms.filter(r => r.facility_id === facility.id);
    const roomIds = new Set(facilityRooms.map(r => r.id));
    const facilityBeds = beds.filter(b => roomIds.has(b.room_id));

    const occupied = facilityBeds.filter(b => !!assignmentByBed[b.id]).length;
    const totalBeds = facilityBeds.length;
    const vacant = totalBeds - occupied;

    const richRooms = facilityRooms.map(room => ({
      ...room,
      beds: beds
        .filter(b => b.room_id === room.id)
        .map(b => ({ ...b, occupied: !!assignmentByBed[b.id] })),
    }));

    return {
      facility,
      totalBeds,
      occupied,
      vacant,
      hospitalHolds: 0,
      snfHolds: 0,
      reserved: 0,
      rooms: richRooms,
    };
  });
}

export function scoreResident({ resident, preAssessment, facilitySummaries, options = {} }) {
  // Bracket access keeps TS from complaining about the inferred `{}` shape
  // of `options` (we don't ship a real type for it).
  const preferredGender = options["preferredGender"];
  const requireHospice = options["requireHospice"];

  // Gender to use: prefer preAssessment override, else resident.gender
  const gender = preferredGender || resident?.gender;

  // Health flags from preAssessment (flag_* fields)
  const flags = {};
  if (preAssessment) {
    const flagKeys = [
      "wound_care", "bedridden", "dementia", "alzheimers", "aggressive",
      "medication_mgmt", "oxygen", "catheter", "hospice", "dialysis",
      "two_person_transfer", "fall_risk", "wandering", "sundowning",
      "insulin_dependent", "tube_feeding"
    ];
    for (const key of flagKeys) {
      flags[key] = !!preAssessment[`flag_${key}`];
    }
  }

  const results = facilitySummaries.map(summary => {
    const { facility, vacant, totalBeds, occupied, hospitalHolds = 0, snfHolds = 0, reserved = 0, rooms = [] } = summary;

    const breakdown = [];
    const issues = [];

    // ── 1. Hard gate: vacancy ──────────────────────────────────────────────
    if (vacant <= 0) {
      return {
        facility,
        score: 0,
        isMatch: false,
        availableBeds: 0,
        breakdown: [{ label: "No Beds", note: "No beds available", points: 0 }],
        issues: ["No beds currently available"],
        summary: { occupied, vacant: 0, totalBeds, hospitalHolds, snfHolds, reserved }
      };
    }

    // ── 2. Vacancy score ───────────────────────────────────────────────────
    const vacancyPoints = vacant === 1 ? 10 : vacant <= 3 ? 15 : 20;
    breakdown.push({ label: "Bed Availability", note: `${vacant} bed(s) available`, points: vacancyPoints });

    // ── 3. Gender match ────────────────────────────────────────────────────
    if (gender) {
      // Count open beds by room type
      const openRoomTypes = new Set();
      for (const room of rooms) {
        const hasVacancy = (room.beds || []).some(b => !b.occupied);
        if (hasVacancy) openRoomTypes.add(room.room_type);
      }

      const femaleOk = openRoomTypes.has("shared_female") || openRoomTypes.has("private");
      const maleOk   = openRoomTypes.has("shared_male")   || openRoomTypes.has("private");

      if (gender === "female") {
        if (femaleOk) {
          breakdown.push({ label: "Gender Match", note: "Female-compatible rooms available", points: 15 });
        } else {
          breakdown.push({ label: "Gender Match", note: "No female-compatible rooms available", points: -20 });
          issues.push("No female-compatible rooms — only male or no gender-specific rooms available");
        }
      } else if (gender === "male") {
        if (maleOk) {
          breakdown.push({ label: "Gender Match", note: "Male-compatible rooms available", points: 15 });
        } else {
          breakdown.push({ label: "Gender Match", note: "No male-compatible rooms available", points: -20 });
          issues.push("No male-compatible rooms — only female or no gender-specific rooms available");
        }
      } else {
        breakdown.push({ label: "Gender Match", note: "Gender not specified", points: 0 });
      }
    } else {
      breakdown.push({ label: "Gender Match", note: "Gender not specified", points: 0 });
    }

    // ── 4. Health flags ────────────────────────────────────────────────────
    if (flags.hospice) {
      if (requireHospice) {
        breakdown.push({ label: "Hospice", note: "Hospice required — confirm facility accepts hospice residents", points: -50 });
        issues.push("Hospice enrolled — verify facility accepts hospice");
      } else {
        breakdown.push({ label: "Hospice", note: "Hospice enrolled — verify acceptance", points: 0 });
        issues.push("Hospice enrolled — confirm facility accepts hospice residents");
      }
    }
    if (flags.oxygen) {
      breakdown.push({ label: "Oxygen", note: "Oxygen-dependent resident — confirm O2 supply on site", points: 0 });
      issues.push("Oxygen dependent — confirm O2 supply and flow rate compatibility");
    }
    if (flags.two_person_transfer) {
      breakdown.push({ label: "Two-Person Transfer", note: "Requires 2-person transfer — confirm staff ratio", points: 0 });
      issues.push("Two-person transfer required — confirm adequate staffing");
    }
    if (flags.dialysis) {
      breakdown.push({ label: "Dialysis", note: "Dialysis required — external scheduling needed", points: 0 });
      issues.push("Dialysis required — confirm transportation and scheduling");
    }
    if (flags.wound_care) {
      breakdown.push({ label: "Wound Care", note: "Active wound care needed", points: 0 });
      issues.push("Wound care required — confirm skilled nursing availability");
    }
    if (flags.tube_feeding) {
      breakdown.push({ label: "Tube Feeding", note: "Tube feeding required", points: 0 });
      issues.push("Tube feeding required — confirm RN availability");
    }
    if (flags.aggressive) {
      breakdown.push({ label: "Behavioral Risk", note: "Aggressive behavior flagged", points: 0 });
      issues.push("Aggressive behavior history — confirm behavioral management capability");
    }
    if (flags.wandering) {
      breakdown.push({ label: "Wandering / Elopement", note: "Wandering risk — confirm secure unit or monitoring", points: 0 });
      issues.push("Wandering / elopement risk — confirm secured environment");
    }
    if (flags.dementia || flags.alzheimers) {
      breakdown.push({ label: "Memory Care", note: "Dementia/Alzheimer's — confirm memory care capability", points: 0 });
      issues.push("Memory care needs — confirm facility has appropriate programming");
    }

    // ── 5. Occupancy rate bonus ────────────────────────────────────────────
    const pct = totalBeds > 0 ? occupied / totalBeds : 0;
    if (pct < 0.5) {
      breakdown.push({ label: "Occupancy Rate", note: "Plenty of space", points: 10 });
    } else if (pct < 0.8) {
      breakdown.push({ label: "Occupancy Rate", note: "Moderate occupancy", points: 5 });
    } else {
      breakdown.push({ label: "Occupancy Rate", note: "Near capacity", points: 0 });
    }

    // ── 6. Hold penalty ────────────────────────────────────────────────────
    const holdCount = hospitalHolds + snfHolds;
    if (holdCount > 0) {
      const penalty = -Math.min(holdCount * 2, 10);
      breakdown.push({ label: "Held Beds", note: `${holdCount} bed(s) temporarily held`, points: penalty });
    }

    const score = breakdown.reduce((sum, b) => sum + b.points, 0);

    return {
      facility,
      score,
      isMatch: true,
      availableBeds: vacant,
      breakdown,
      issues,
      summary: { occupied, vacant, totalBeds, hospitalHolds, snfHolds, reserved }
    };
  });

  // Sort: no-match to bottom, then by score desc, ties by vacancy desc
  results.sort((a, b) => {
    if (a.isMatch && !b.isMatch) return -1;
    if (!a.isMatch && b.isMatch) return 1;
    if (b.score !== a.score) return b.score - a.score;
    return b.availableBeds - a.availableBeds;
  });

  // Assign rank positions (only matching ones get a rank number)
  let rank = 1;
  for (const r of results) {
    if (r.isMatch) r.rank = rank++;
    else r.rank = null;
  }

  return results;
}

export function scoreBadge(result) {
  if (!result.isMatch) return { label: "No Beds", color: "bg-gray-100 text-gray-500 border-gray-200" };
  if (result.score >= 40) return { label: `Strong Match · ${result.score}`, color: "bg-emerald-100 text-emerald-700 border-emerald-200" };
  if (result.score >= 20) return { label: `Possible Match · ${result.score}`, color: "bg-amber-100 text-amber-700 border-amber-200" };
  return { label: `Weak Match · ${result.score}`, color: "bg-red-100 text-red-700 border-red-200" };
}