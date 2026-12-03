// Guided visit data calls: the ONE seam between GuidedVisit and the database (SLICE2 contract v1.5 section 10).
//
// Real calls to Visit-DB's functions, names and arguments exactly as in supabase/migrations/20261203165000_walkthrough_visit.sql (PR #1390):
//   visit_get(p_walkthrough_id uuid)                                                                        returns jsonb
//   visit_steps_get()                                                                                       returns jsonb
//   visit_step_mark(p_walkthrough_id uuid, p_step_no integer, p_action text, p_client_time timestamptz default null,
//                   p_queued boolean default false)                                                         returns jsonb
//   visit_set_over_reason(p_walkthrough_id uuid, p_reason_code text, p_reason_text text default null)       returns jsonb
//
// STATUS: that migration is NOT applied live. Until it is, every call here answers "Not available yet." and nothing is faked. There is NO mock in
// this file: the test-only stand-in lives in the visit component's __tests__ folder and is swapped in by tests with vi.mock.
//
// NOT here on purpose: visit_skip_arrival, visit_skip_departure and visit_set_location. StampPanel's stampApi.js owns those.
// Practice (no real walkthrough) never calls the writers. The database answers a Practice walkthrough { ok:true, practice:true } at the top level.
//
// Answer shape for every export: { ok:true, ... } or { ok:false, code?, error } where `error` is a plain sentence the screen can show as it is.
import { supabase } from "@/lib/supabaseClient";

export const NOT_AVAILABLE = "Not available yet.";
export const NO_ACCESS = "You do not have access to this.";

// The database's own `code` values, each with the plain sentence this screen shows. The text is ours, not the database's, so a wording change in
// SQL cannot change what she reads. A code that is not listed keeps the database's `error` text.
export const CODE_MESSAGES = {
  reason_text_required: "Add a few words for “other”.",
  no_arrival: "Record your arrival first.",
  no_visit: "This visit has not started. Record your arrival first.",
  already_checked_out: "You have already checked out.",
  step_not_started: "Start this step before you end it.",
  cancelled: "This walkthrough was cancelled.",
  already_submitted: "This walkthrough is already submitted.",
  invalid_value: "That is not a valid choice.",
};

function failure(error, code) {
  return { ok: false, ...(code ? { code } : {}), error };
}

// A thrown / returned PostgREST error. 42501 = the database refused the caller. A missing function (not applied yet) reads "Not available yet.".
export function normalizeError(error) {
  if (!error) return failure(NOT_AVAILABLE);
  if (error.code === "42501") return failure(NO_ACCESS, "forbidden");
  const msg = String(error.message || "");
  if (error.code === "42883" || error.code === "PGRST202" || /could not find the function|does not exist/i.test(msg)) {
    return failure(NOT_AVAILABLE, "unavailable");
  }
  return failure(msg || "Something went wrong. Please try again.");
}

// Maps the database's own { ok:false, code, error } to the plain sentence for that code.
function plain(r) {
  if (r && r.ok === false) return failure(CODE_MESSAGES[r.code] || r.error || NOT_AVAILABLE, r.code);
  return r;
}

async function rpc(name, args) {
  try {
    const { data, error } = await supabase.rpc(name, args);
    if (error) return normalizeError(error);
    if (data && typeof data === "object") return plain(data);
    return failure(NOT_AVAILABLE, "unavailable");
  } catch (e) {
    return normalizeError(e);
  }
}

/**
 * visit_get(p_walkthrough_id). A REAL walkthrough answers { ok, practice:false, visit:{ id, walkthrough_id, arrival_at, server_now, home_count,
 * allowed_minutes, grace_minutes, enforce, minutes_so_far, actual_minutes, elapsed_microseconds, over, closed, no_checkout, late_checkout,
 * minutes_reliable, reason_code, reason_text, arrival_skipped, departure_skipped, arrival_location, departure_location, steps } } or, before the
 * arrival created the visit row, { ok:false, code:'no_visit' }. A PRACTICE walkthrough answers { ok, practice:true, home_count, allowed_minutes,
 * grace_minutes, enforce, server_now } at the top level and stores nothing.
 */
export function visitGet({ walkthroughId }) {
  return rpc("visit_get", { p_walkthrough_id: walkthroughId });
}

/** visit_steps_get(): { ok, steps:[{ step_no, key, title, hint_text, sort }] }. 42501 for anyone who is not an overseer or leadership. */
export function visitStepsGet() {
  return rpc("visit_steps_get", {});
}

/**
 * visit_step_mark(p_walkthrough_id, p_step_no 1..5, p_action 'start'|'end', p_client_time). Server time is stored, first stamp wins; the device time
 * is only kept beside it. This screen never queues, so p_queued is not sent (the database default, false, applies).
 * Answers { ok, step:{ step_no, started_at, ended_at, started_synced_late, ended_synced_late } }; Practice { ok, practice:true }.
 * codes: cancelled, already_submitted, invalid_value, no_visit, step_not_started.
 */
export function visitStepMark({ walkthroughId, stepNo, action, clientTimeMs }) {
  const args = { p_walkthrough_id: walkthroughId, p_step_no: stepNo, p_action: action };
  if (Number.isFinite(clientTimeMs)) args.p_client_time = new Date(clientTimeMs).toISOString();
  return rpc("visit_step_mark", args);
}

/**
 * visit_set_over_reason(p_walkthrough_id, p_reason_code, p_reason_text). Four picker codes only; call it BEFORE the departure is stamped.
 * Answers { ok:true } (Practice { ok:true, practice:true }).
 * codes: invalid_value, reason_text_required, no_arrival, no_visit, already_checked_out.
 */
export function visitSetOverReason({ walkthroughId, reasonCode, reasonText = null }) {
  return rpc("visit_set_over_reason", { p_walkthrough_id: walkthroughId, p_reason_code: reasonCode, p_reason_text: reasonText });
}

// ---- DORMANT: Visit-DB has no counterpart ("NOT IN THIS MIGRATION: step tasks"). Gated by CLOSE_STEP_TASKS_ON_NEXT (visitLogic.js), which is false. ----
// They make no database call and never pretend to succeed: if the switch were turned on today they would say "Not available yet.".

/** Would close one step's task (`step` is 1-based). No database function exists for it. */
export async function visitCloseStepTask() {
  return failure(NOT_AVAILABLE, "unavailable");
}

/** Would close the walkthrough step's task. No database function exists for it. */
export async function visitCloseWalkthroughTask() {
  return failure(NOT_AVAILABLE, "unavailable");
}
