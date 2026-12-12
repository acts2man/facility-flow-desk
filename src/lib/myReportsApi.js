/**
 * My Reports: the database functions behind it, all read-only.
 *   overseer_my_reports            - her own late tasks, over-time visits and visit minutes (database decides every row)
 *   (scorecards)                   - read through listScorecardsForHome() of overseerReportApi.js, which wraps the existing per-home scorecard read
 *                                    as-is; scoring and the scorecard screen are untouched, and no scorecard function is named in this file
 * Every function resolves to { ok:true, ... } or { ok:false, error, notAvailable? } and never throws.
 * The transport is injectable (setMyReportsTransport) so tests need no browser client.
 */
import { supabase } from "@/lib/supabaseClient";
import { normaliseReportError, NOT_AVAILABLE, LOAD_FAILED, listScorecardsForHome } from "@/lib/overseerReportApi";

/** The one database function this module calls itself. Scorecards go through the existing report API, unchanged. */
export const MY_REPORTS_FUNCTIONS = Object.freeze(["overseer_my_reports"]);

const defaultTransport = (name, args) => supabase.rpc(name, args);
let transport = defaultTransport;

/** Test seam. Pass null to restore the real client. */
export function setMyReportsTransport(fn) {
  transport = typeof fn === "function" ? fn : defaultTransport;
}

async function call(name, args) {
  if (!MY_REPORTS_FUNCTIONS.includes(name)) throw new Error(`myReportsApi: ${name} is not a My Reports function`);
  try {
    const { data, error } = await transport(name, args);
    if (error) return normaliseReportError(error);
    if (!data || typeof data !== "object") return { ok: false, error: NOT_AVAILABLE, notAvailable: true };
    if (data.ok === false) return { ok: false, error: data.error || LOAD_FAILED };
    return { ...data, ok: true };
  } catch (e) {
    return normaliseReportError(e);
  }
}

/** -> { ok, week_start, week_end, current_week, start_week, homes, tasks, visits_over, visit_minutes } */
export const getMyReports = ({ weekStart = null, facilityId = null, includeTest = false } = {}) =>
  call("overseer_my_reports", { p_week_start: weekStart, p_facility_id: facilityId, p_include_test: !!includeTest });

/** -> { ok, scorecards:[...] } for one home and one week (belongs to the home: any overseer assigned to it may read it). */
export const getHomeScorecards = (facilityId, weekStart) => listScorecardsForHome(facilityId, weekStart, 20);
