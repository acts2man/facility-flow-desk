/**
 * Leadership report: the only caller of scorecard_week_overview, scorecard_get and
 * scorecard_list_for_home (Slice 2 contract section 4). Read only; no table is touched and
 * nothing here writes. Every function resolves to { ok:true, ... } or { ok:false, error, notAvailable? }
 * and never throws, so a missing function (migration not applied yet) or a refusal shows a calm
 * sentence instead of a crash.
 *
 * Shapes are the recorded responses in supabase/tests/scorecard/samples/ (copied verbatim into
 * src/lib/__fixtures__/report.*.sample.json). A refusal is a raised 42501 'You do not have access to this.'
 *
 * The transport is injectable (setReportTransport) so tests need no browser client.
 */
import { supabase } from "@/lib/supabaseClient";

export const NOT_AVAILABLE = "Not available yet.";
export const NO_ACCESS = "You do not have access to this.";
export const LOAD_FAILED = "This could not be loaded right now. Please try again.";

/** The three database functions this module may call. Nothing else. */
export const REPORT_FUNCTIONS = Object.freeze([
  "scorecard_week_overview",
  "scorecard_get",
  "scorecard_list_for_home",
]);

/** (name, args) -> Promise<{ data, error }>, the shape supabase.rpc returns. */
const defaultTransport = (name, args) => supabase.rpc(name, args);
let transport = defaultTransport;

/** Test seam. Pass null to restore the real client. */
export function setReportTransport(fn) {
  transport = typeof fn === "function" ? fn : defaultTransport;
}

function isMissingFunction(error) {
  const text = `${error?.code || ""} ${error?.message || ""}`;
  return /PGRST202|42883|Could not find the function|does not exist|404/i.test(text);
}

/** Any thrown or returned failure -> { ok:false, error }. */
export function normaliseReportError(error) {
  if (!error) return { ok: false, error: LOAD_FAILED };
  if (error.code === "42501" || /permission denied|do not have access/i.test(error.message || "")) {
    return { ok: false, error: NO_ACCESS };
  }
  if (isMissingFunction(error)) return { ok: false, error: NOT_AVAILABLE, notAvailable: true };
  return { ok: false, error: LOAD_FAILED };
}

async function call(name, args) {
  if (!REPORT_FUNCTIONS.includes(name)) throw new Error(`overseerReportApi: ${name} is not a report function`);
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

/** -> { ok, homes:[{facility_id, home_number, name, kinds:{resident|facility|staff:{id,status,scores,due_date,late_work_days,submitted_at}}}] }  (leadership) */
export const getWeekOverview = (weekStart) => call("scorecard_week_overview", { p_week_start: weekStart });

/** -> { ok, scorecard, scores, answers:[...] }  (leadership reads any scorecard) */
export const getScorecard = (scorecardId) => call("scorecard_get", { p_scorecard_id: scorecardId });

/** -> { ok, scorecards:[...] }. Not used by the screen yet (history is out of scope); kept so this module owns all three. */
export const listScorecardsForHome = (facilityId, weekStart = null, limit = 20) =>
  call("scorecard_list_for_home", { p_facility_id: facilityId, p_week_start: weekStart, p_limit: limit });
