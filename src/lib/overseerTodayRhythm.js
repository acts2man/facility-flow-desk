// Tuesday / Wednesday section on the Administrator Overseer's Today tab: the pure rules (no React, no network).
//
// The ORDER is decided by the database function overseer_tuesday_ranking() (migration 20261207055500). This file never ranks, sorts or
// re-orders anything: it checks the answer's shape and words the lines. She cannot reorder the list, and neither can this file.
//
// FALLBACK (the rule this file protects): the section is an ADDITION above the plain list of her homes. normalizeRhythm() answers null for
// anything it does not fully understand, a null answer draws nothing, and the plain list below is drawn whether or not this section is.
import { pageOpen } from "@/lib/overseerAccess";

/** The page switch: overseer_rule key "page_open.today_rhythm". Troy turns it on; it ships "false". */
export const TODAY_RHYTHM_PAGE = "today_rhythm";
export const todayRhythmOpen = (rules) => pageOpen(rules, TODAY_RHYTHM_PAGE);

export const NEEDED_HEADING = "Walkthrough still needed - do this first";
export const TUESDAY_HEADING = "Tuesday";
export const WEDNESDAY_HEADING = "Wednesday";
export const MAR_LINE = "MAR checks";
export const WEDNESDAY_EMPTY = "No homes on Wednesday.";
export const PLAIN_LIST_HEADING = "All your homes";
export const MONDAY_HEADING = "Today - Monday";
export const MONDAY_LINE = "Walkthroughs are due today";
export const MONDAY_DONE = "All walkthroughs are in. Nice work.";
export const TODAY_PREFIX = "Today - ";

/**
 * Pacific weekday of a 'YYYY-MM-DD' date (0 = Sunday ... 6 = Saturday), or null when it cannot be read.
 * Pass todayLA() (never a UTC ISO slice), so 5 PM on a Monday is still Monday.
 */
export function weekdayOf(ymd) {
  const m = typeof ymd === "string" ? ymd.match(/^(\d{4})-(\d{2})-(\d{2})$/) : null;
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return Number.isNaN(d.getTime()) ? null : d.getUTCDay();
}

/**
 * Which part of the week today is, for the Today tab (owner request 2026-12-21: on Monday she should see TODAY's
 * schedule first, not Tuesday's): "monday" | "tuesday" | "wednesday" | null (any other day, or an unreadable date).
 */
export function rhythmDay(ymd) {
  const w = weekdayOf(ymd);
  return w === 1 ? "monday" : w === 2 ? "tuesday" : w === 3 ? "wednesday" : null;
}

const isHome = (h) => !!h && typeof h === "object" && typeof h.facility_id === "string" && h.facility_id.length > 0;
const count = (n) => (Number.isFinite(Number(n)) && Number(n) >= 0 ? Number(n) : 0);

function cleanHome(h) {
  return {
    facility_id: h.facility_id,
    home_number: h.home_number ?? null,
    name: typeof h.name === "string" ? h.name : "Home",
    rank: h.rank == null ? null : Number(h.rank),
    health_safety: count(h.health_safety),
    licensing_compliance: count(h.licensing_compliance),
    other: count(h.other),
  };
}

/**
 * The database answer -> what the screen draws, or null when the answer is missing, refused, malformed or empty (null draws nothing).
 * @returns {null|{needed: object[], priority: object[], wednesday: object[], mar_checks: boolean}}
 */
export function normalizeRhythm(data) {
  if (!data || typeof data !== "object" || data.ok !== true) return null;
  const t = data.tuesday;
  if (!t || typeof t !== "object") return null;
  const { needed, priority } = t;
  const wednesday = data.wednesday;
  if (!Array.isArray(needed) || !Array.isArray(priority) || !Array.isArray(wednesday)) return null;
  if (![...needed, ...priority, ...wednesday].every(isHome)) return null;
  const out = {
    needed: needed.map(cleanHome),
    priority: priority.map(cleanHome),
    wednesday: wednesday.map(cleanHome),
    mar_checks: t.mar_checks === true,
  };
  // Nothing to say (she has no homes): draw nothing rather than two empty headings.
  if (out.needed.length + out.priority.length + out.wednesday.length === 0) return null;
  return out;
}

export function rhythmHomeLabel(h) {
  return `${h.home_number ? `#${h.home_number} ` : ""}${h.name || "Home"}`;
}

export const rhythmHomePath = (facilityId) => `/care-home?facility_id=${encodeURIComponent(facilityId)}`;

/** "Health & safety 3 - Licensing 2 - Other 1" (the three counts the ranking used). */
export function issuesLine(h) {
  return `Health & safety ${h.health_safety} · Licensing ${h.licensing_compliance} · Other ${h.other}`;
}
