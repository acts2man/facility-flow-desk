// Guided visit data calls: the ONE seam between GuidedVisit and the database.
//
// Real calls to the database functions, names and arguments exactly as in
//   supabase/migrations/20261203183000_walkthrough_visit.sql      (visit_get, visit_steps_get, visit_step_mark, visit_set_over_reason)
//   supabase/migrations/20261207043500_walkthrough_pause_stop.sql (visit_interrupt, visit_resume; adds the 'interrupted' answer to
//                                                                  visit_step_mark and the 20 to 500 character rule to visit_set_over_reason)
//   visit_get(p_walkthrough_id uuid)                                                                        returns jsonb
//   visit_steps_get()                                                                                       returns jsonb
//   visit_step_mark(p_walkthrough_id uuid, p_step_no integer, p_action text, p_client_time timestamptz default null,
//                   p_queued boolean default false)                                                         returns jsonb
//   visit_set_over_reason(p_walkthrough_id uuid, p_reason_code text, p_reason_text text default null)       returns jsonb
//   visit_interrupt(p_walkthrough_id uuid, p_kind text, p_reason_code text, p_reason_text text,
//                   p_photo_path text default null, p_skip_reason text default null)                        returns jsonb
//   visit_resume(p_walkthrough_id uuid, p_photo_path text default null, p_skip_reason text default null)   returns jsonb
//
// There is NO mock in this file: the test-only stand-in lives in the visit component's __tests__ folder and is swapped in by tests with vi.mock.
// NOT here on purpose: visit_skip_arrival, visit_skip_departure and visit_set_location (StampPanel's stampApi.js owns those), and any step
// task call: the five steps are timed checkpoints only (Troy, 2026-12-08); step tasks are a follow-up PR with a migration.
// Practice (a real walkthrough with no facility) answers { ok:true, practice:true } from every writer and stores nothing.
//
// Answer shape for every export: { ok:true, ... } or { ok:false, code?, error } where `error` is a plain sentence the screen can show as it is.
import { supabase } from "@/lib/supabaseClient";

export const NOT_AVAILABLE = "Not available yet.";
export const NO_ACCESS = "You do not have access to this.";

// The database's own `code` values, each with the plain sentence this screen shows. The text is ours, so a wording change in SQL cannot change
// what she reads. A code that is not listed keeps the database's `error` text (for example 'interrupted', whose sentence differs for a pause and a stop).
export const CODE_MESSAGES = {
  reason_code_invalid: "Choose one of the reasons in the list.",
  reason_text_required: "Explain what happened (20 to 500 characters).",
  reason_too_short: "Add a little more: the explanation needs at least 20 characters.",
  reason_too_long: "Keep the explanation to 500 characters or fewer.",
  reason_junk: "Write a real explanation in your own words, not repeated characters.",
  photo_or_reason: "Add a photo, or write at least 10 characters about why there is none (not both).",
  no_arrival: "Record your arrival first.",
  no_visit: "This visit has not started. Record your arrival first.",
  already_checked_out: "You have already checked out.",
  step_not_started: "Start this step before you end it.",
  cancelled: "This walkthrough was cancelled.",
  already_submitted: "This walkthrough is already submitted.",
  invalid_value: "That is not a valid choice.",
  not_available: "Pause and stop are not available for this visit.",
  not_interrupted: "Your walkthrough is not paused or stopped.",
  stop_already_used: "This walkthrough has already been stopped once. It can be paused, not stopped again.",
};

function failure(error, code) {
  return { ok: false, ...(code ? { code } : {}), error };
}

// A thrown / returned PostgREST error. 42501 = the database refused the caller. A missing function reads "Not available yet.".
// A trigger's refusal while a pause or stop is open (55000, hint visit_interrupted) keeps its own sentence and gets the code 'interrupted'.
export function normalizeError(error) {
  if (!error) return failure(NOT_AVAILABLE);
  if (error.code === "42501") return failure(NO_ACCESS, "forbidden");
  const msg = String(error.message || "");
  if (error.code === "42883" || error.code === "PGRST202" || /could not find the function|does not exist/i.test(msg)) {
    return failure(NOT_AVAILABLE, "unavailable");
  }
  if (error.hint === "visit_interrupted") return failure(msg || "Your walkthrough is paused. Resume it first.", "interrupted");
  return failure(msg || "Something went wrong. Please try again.");
}

// Maps the database's own { ok:false, code, error } to the plain sentence for that code.
// `keepText`: codes for which this call's database sentence is already the friendly one and must NOT be replaced by the generic one. visit_set_over_reason
// answers 'invalid_value' for BOTH "not one of the reasons" and "over 500 characters", each with its own plain sentence, so that call keeps it.
function plain(r, keepText = []) {
  if (r && r.ok === false) {
    const kept = keepText.includes(r.code) && r.error ? r.error : null;
    return failure(kept || CODE_MESSAGES[r.code] || r.error || NOT_AVAILABLE, r.code);
  }
  return r;
}

async function rpc(name, args, keepText = []) {
  try {
    const { data, error } = await supabase.rpc(name, args);
    if (error) return normalizeError(error);
    if (data && typeof data === "object") return plain(data, keepText);
    return failure(NOT_AVAILABLE, "unavailable");
  } catch (e) {
    return normalizeError(e);
  }
}

/**
 * visit_get(p_walkthrough_id). A REAL walkthrough answers { ok, practice:false, visit:{ id, walkthrough_id, arrival_at, server_now, home_count,
 * allowed_minutes, grace_minutes, enforce, minutes_so_far, elapsed_microseconds (ACTIVE time), actual_minutes, over, closed, no_checkout, late_checkout,
 * minutes_reliable, reason_code, reason_text, arrival_skipped, departure_skipped, arrival_location, departure_location, wall_microseconds,
 * excused_pause_microseconds, stopped_microseconds, pause_allowance_left_microseconds, interruption:{ id, kind, started_at }|null, stop_used, steps } }
 * or, before the arrival created the visit row, { ok:false, code:'no_visit' }. A PRACTICE walkthrough answers { ok, practice:true, home_count,
 * allowed_minutes, grace_minutes, enforce, server_now } at the top level and stores nothing.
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
 * codes: cancelled, already_submitted, invalid_value, no_visit, step_not_started, interrupted (a pause or stop is open).
 */
export function visitStepMark({ walkthroughId, stepNo, action, clientTimeMs }) {
  const args = { p_walkthrough_id: walkthroughId, p_step_no: stepNo, p_action: action };
  if (Number.isFinite(clientTimeMs)) args.p_client_time = new Date(clientTimeMs).toISOString();
  return rpc("visit_step_mark", args);
}

/**
 * visit_set_over_reason(p_walkthrough_id, p_reason_code, p_reason_text). Four picker codes; the text is required for EVERY code (20 to 500 trimmed
 * characters, junk-checked). Call it BEFORE the departure is stamped. Answers { ok:true } (Practice { ok:true, practice:true }).
 * codes: invalid_value (a code outside the list OR over 500 characters; the database sentence says which and is kept), reason_text_required,
 * reason_too_short, reason_junk, no_arrival, no_visit, already_checked_out. (visit_interrupt answers the longer codes reason_code_invalid and
 * reason_too_long instead; CODE_MESSAGES covers both.)
 */
export function visitSetOverReason({ walkthroughId, reasonCode, reasonText = null }) {
  return rpc("visit_set_over_reason", { p_walkthrough_id: walkthroughId, p_reason_code: reasonCode, p_reason_text: reasonText }, ["invalid_value"]);
}

/**
 * visit_interrupt(p_walkthrough_id, p_kind 'pause'|'stop', reason code + text, then a photo path OR a typed "why no photo", never both).
 * Answers { ok, replayed, interruption:{ id, kind, started_at }, makeup_task_id, pause_allowance_left_microseconds }; Practice { ok, practice:true }.
 * codes: not_available (the guide switch was off at arrival), no_arrival, no_visit, already_checked_out, already_interrupted, stop_already_used,
 * photo_or_reason, invalid_value (the database's own sentence is kept: "Choose pause or stop." or "The photo is missing or not valid."), and the
 * reason codes above.
 */
export function visitInterrupt({ walkthroughId, kind, reasonCode, reasonText, photoPath = null, skipReason = null }) {
  return rpc("visit_interrupt", {
    p_walkthrough_id: walkthroughId, p_kind: kind, p_reason_code: reasonCode, p_reason_text: reasonText,
    p_photo_path: photoPath, p_skip_reason: skipReason,
  }, ["invalid_value"]);
}

/**
 * visit_resume(p_walkthrough_id, photo path OR typed "why no photo"). Answers { ok, replayed, interruption:{ ..., ended_at },
 * pause_allowance_left_microseconds }; Practice { ok, practice:true }. codes: not_interrupted, photo_or_reason, invalid_value (the database sentence,
 * "The photo is missing or not valid.", is kept), not_available, no_visit.
 */
export function visitResume({ walkthroughId, photoPath = null, skipReason = null }) {
  return rpc("visit_resume", { p_walkthrough_id: walkthroughId, p_photo_path: photoPath, p_skip_reason: skipReason }, ["invalid_value"]);
}
