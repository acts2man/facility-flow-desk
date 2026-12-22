// Shared facility-picker helper — every facility dropdown in the app should
// build its option list through this, instead of hand-rolling a
// filter+sort each time.
//
// "Operating homes" = facilities we actually run day to day (facility_type
// === "main"). Bed-lease PARTNER facilities (facility_type === "bed_lease")
// and room-and-board homes (facility_type === "room_and_board") are excluded:
// their costs roll up under Sacramento Senior Care, but they are not homes we
// operate. This mirrors the same distinction already made by the
// `operating` CTE in the get_reserve_targets() Postgres function
// (supabase/migrations/20260911042413_reserve_budget_engine.sql) and by
// src/lib/myHomesNav.js's CARE_HOME_FACILITY_TYPES.
//
// Sort is NUMERIC by home_number — "#2, #4, #10, #31", never string-sorted
// (which would put "#10" before "#2").

/** Facility types that are not operating homes we run. */
export const NON_OPERATING_FACILITY_TYPES = ["bed_lease", "room_and_board", "office"];

function homeNumberSortValue(f) {
  const n = parseInt(String(f?.home_number ?? "").replace(/[^0-9]/g, ""), 10);
  return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY;
}

/**
 * Operating homes only, sorted numerically by home_number.
 * Facilities with no home_number sort last (stable, alphabetical by name
 * among themselves).
 *
 * @param {object[]} facilities  Raw Facility records
 * @param {object} [options]
 * @param {boolean} [options.includeInactive=false]  Keep status !== "active" rows too
 * @returns {object[]}
 */
export function getOperatingFacilities(facilities = [], { includeInactive = false } = {}) {
  const excluded = new Set(NON_OPERATING_FACILITY_TYPES);
  return (facilities || [])
    .filter(f => f && !excluded.has(f.facility_type))
    .filter(f => includeInactive || (f.status ?? "active") === "active")
    .sort((a, b) => {
      const diff = homeNumberSortValue(a) - homeNumberSortValue(b);
      if (diff !== 0) return diff;
      return String(a?.name || "").localeCompare(String(b?.name || ""), "en");
    });
}

/**
 * Homes a person may pick for NEW work: every facility whose status is active
 * (a row with no status counts as active), plus any ids passed in keepIds so a
 * record that already points at a retired home still shows its value.
 * Retired homes (status "inactive", e.g. the bed lease homes closed in
 * December 2026) are left out. Finance and report pickers that must reach old
 * history do not use this.
 *
 * @param {object[]} facilities
 * @param {Array<string|null|undefined>} [keepIds]
 * @returns {object[]}  same order as given
 */
export function pickableFacilities(facilities = [], keepIds = []) {
  const keep = new Set((keepIds || []).filter(Boolean));
  return (facilities || []).filter(
    (f) => f && ((f.status ?? "active") === "active" || keep.has(f.id)),
  );
}
