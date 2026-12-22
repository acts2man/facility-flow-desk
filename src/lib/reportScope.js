// Shared scoping helpers for the Financial Reports resident-data reports.
//
// The LLC scope selector (see src/components/finance/LLCContext.jsx) publishes
// `scopeLLCIds` as LLC *code* strings ("LLC-0003"), because that is what the
// records themselves store (Resident.llc_id, Facility.llc_id). Every report used
// to hand-roll a `scopedLLCCodes` set that matched those values against
// `llc.id` (a UUID) — which never matched, produced an empty set, and fell
// through to "no filtering". These helpers are the single implementation.

import { differenceInDays, parseISO, format } from "date-fns";
import { todayLA } from "@/lib/dateLA";

/**
 * Build the set of LLC *code* strings ("LLC-0003") a report should filter on.
 *
 * Accepts scope values that are EITHER llc.id (uuid) OR llc.llc_id (code), so
 * it works no matter which shape the caller's scope state holds.
 *
 * @param {string[]} scopeLLCIds  LLC ids and/or codes currently in scope
 * @param {object[]} allLLCs      Every LLC record ({ id, llc_id, name })
 * @returns {Set<string>|null}    Codes to filter on, or null meaning
 *                                "all LLCs / no filtering".
 */
export function buildScopedLLCCodes(scopeLLCIds = [], allLLCs = []) {
  if (!allLLCs?.length || !scopeLLCIds?.length) return null;

  const codes = new Set();
  for (const v of scopeLLCIds) {
    const byId = allLLCs.find(l => l.id === v);
    if (byId?.llc_id) { codes.add(byId.llc_id); continue; }
    const byCode = allLLCs.find(l => l.llc_id === v);
    if (byCode?.llc_id) codes.add(byCode.llc_id);
  }
  if (codes.size === 0) return null;

  const allCodes = allLLCs.map(l => l.llc_id).filter(Boolean);
  if (codes.size >= allCodes.length) return null; // everything selected == no filter
  return codes;
}

/**
 * Active facilities inside the current LLC scope, sorted by display name.
 * Facility.llc_id is a code string, so it is matched against the same set.
 *
 * @param {object[]} facilities
 * @param {Set<string>|null} scopedLLCCodes
 * @param {object} [options]
 * @param {string[]} [options.excludeTypes]  facility_type values to leave out
 *        (NON_LICENSED_FACILITY_TYPES for the LIC 602/603/625 compliance
 *        reports). Default: nothing excluded — existing callers are unaffected.
 * @returns {object[]}
 */
export function facilitiesInScope(facilities = [], scopedLLCCodes = null, { excludeTypes } = {}) {
  const excluded = excludeTypes?.length ? new Set(excludeTypes) : null;
  return (facilities || [])
    .filter(f => f?.status === "active")
    .filter(f => !scopedLLCCodes || scopedLLCCodes.has(f.llc_id))
    .filter(f => !excluded || !excluded.has(f?.facility_type))
    .sort((a, b) => String(a?.name || "").localeCompare(String(b?.name || ""), "en", { numeric: true }));
}

/**
 * Facility types that are not SSC-licensed RCFEs, and whose residents are
 * therefore out of scope for the LIC 602/603/625 compliance reports: SSC does
 * not hold those records. Bed-lease homes are partner facilities (the partner's
 * licensee holds them); room-and-board is not a licensed RCFE at all.
 *
 * Single definition shared by the Home dropdown on /finance-reports and the
 * three LIC report components.
 */
export const NON_LICENSED_FACILITY_TYPES = ["bed_lease", "room_and_board", "office"];

/**
 * Drop residents whose assigned facility is one of the excluded types.
 *
 * A resident with a null / unknown assigned_facility_id is KEPT: they are not
 * leased, they are unassigned, and an unassigned resident missing a LIC record
 * is exactly the compliance gap these reports exist to surface.
 *
 * @param {object[]} residents
 * @param {Record<string, object>} facilityMap  facility.id -> facility record
 * @param {string[]} [excludeTypes]
 * @returns {object[]}
 */
export function excludeResidentsByFacilityType(residents = [], facilityMap = {}, excludeTypes = []) {
  if (!excludeTypes?.length) return residents || [];
  const excluded = new Set(excludeTypes);
  return (residents || []).filter(r => {
    const facility = facilityMap?.[r?.assigned_facility_id];
    return !facility || !excluded.has(facility.facility_type);
  });
}

/**
 * Human label for the current LLC scope — always the LLC *name*, never the code.
 *
 * @param {Set<string>|null} scopedLLCCodes
 * @param {object[]} allLLCs
 * @param {string} allLabel  Label used when nothing is narrowed
 */
export function scopedLLCLabel(scopedLLCCodes, allLLCs = [], allLabel = "All Entities") {
  if (!scopedLLCCodes) return allLabel;
  const names = (allLLCs || [])
    .filter(l => scopedLLCCodes.has(l.llc_id))
    .map(l => l.name)
    .filter(Boolean);
  if (names.length === 0) return allLabel;
  if (names.length === 1) return names[0];
  return `${names.length} LLCs`;
}

/** Drop the UI-only "#NN " home-number prefix from a facility name. */
export function cleanFacilityName(name) {
  return String(name || "").replace(/^#\d+\s*/, "").trim();
}

/** Filename-safe slug: "#11 Loving Legacy Senior Care II" -> "loving_legacy_senior_care_ii". */
export function slugify(value) {
  return cleanFacilityName(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

// ── Compliance status (LIC 602 / 603 / 625) ──────────────────────────────────

export const COMPLIANCE_STATUS_OPTIONS = [
  { value: "all",            label: "All Statuses",        caption: null },
  { value: "no_record",      label: "No Record on File",   caption: "No record on file" },
  { value: "expired",        label: "Expired",             caption: "Expired only" },
  { value: "expiring_30",    label: "Expiring ≤ 30 Days",  caption: "Expiring ≤ 30 days" },
  { value: "missing_expiry", label: "Missing Expiry Date", caption: "Missing expiry date" },
  { value: "current",        label: "Current",             caption: "Current only" },
];

const CAPTION_BY_STATUS = Object.fromEntries(
  COMPLIANCE_STATUS_OPTIONS.map(o => [o.value, o.caption]),
);

/**
 * Classify one compliance record against the as-of date.
 *
 * @param {object|null} record   The LIC 602/603/625 record, or null when none
 * @param {Date} asOfDate
 * @returns {"no_record"|"missing_expiry"|"expired"|"expiring_30"|"current"}
 */
export function complianceStatusOf(record, asOfDate) {
  if (!record) return "no_record";
  if (!record.expiration_date) return "missing_expiry";
  let days;
  try {
    days = differenceInDays(parseISO(record.expiration_date), asOfDate);
  } catch {
    return "missing_expiry";
  }
  if (Number.isNaN(days)) return "missing_expiry";
  if (days < 0) return "expired";
  if (days <= 30) return "expiring_30";
  return "current";
}

/**
 * One-line scope caption rendered above a report table, e.g.
 * "Golden Heritage Senior Care · #11 Loving Legacy Senior Care II · Expired only · as of 08/05/2026".
 * Uses the LLC name and the home name — never the LLC code.
 */
export function buildScopeCaption({ llcLabel, homeName, complianceStatus, asOf } = {}) {
  const parts = [];
  if (llcLabel) parts.push(llcLabel);
  if (homeName) parts.push(homeName);
  const caption = CAPTION_BY_STATUS[complianceStatus];
  if (caption) parts.push(caption);
  parts.push(`as of ${formatAsOf(asOf)}`);
  return parts.join(" · ");
}

function formatAsOf(asOf) {
  const value = asOf || todayLA();
  try {
    return format(parseISO(value), "MM/dd/yyyy");
  } catch {
    return value;
  }
}

/**
 * CSV filename carrying the report scope: home slug first, then the LLC name,
 * then "all_entities". A non-"all" compliance status is appended.
 * e.g. buildReportFilename("lic602", { homeName: "#11 Loving Legacy Senior Care II",
 *      complianceStatus: "expired" }) -> "lic602_loving_legacy_senior_care_ii_expired.csv"
 */
export function buildReportFilename(prefix, { homeName, llcLabel, complianceStatus } = {}) {
  const scopeSlug = slugify(homeName) || slugify(llcLabel) || "all_entities";
  const statusSlug = complianceStatus && complianceStatus !== "all" ? `_${complianceStatus}` : "";
  return `${prefix}_${scopeSlug}${statusSlug}.csv`;
}
