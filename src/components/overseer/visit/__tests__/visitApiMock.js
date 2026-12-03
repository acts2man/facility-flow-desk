// TEST-ONLY stand-in for src/lib/visitApi.js. Tests swap it in with vi.mock("@/lib/visitApi", () => import("./visitApiMock")).
// Nothing in src/ outside __tests__ imports this file, so no mock path can run in production (a test checks that).
// It imitates the database as described in migration 20261203165000_walkthrough_visit.sql (PR #1390), which is not applied live.
// Same exports as the real file, plus __mock (the fake database's controls) and MOCK_STEPS.

export const VISIT_API_IS_MOCK = true;

// Placeholder tip texts (the real texts come from visit_steps_get; the five texts of contract V2 are seeded by Visit-DB's migration).
// Step 4 says "your allowed time" and never a number, because the allowed time differs per overseer.
const MOCK_STEP_ROWS = [
  { step_no: 1, key: "greeting", title: "Greeting", hint_text: "Greet the caregivers and residents. Say why you are here today.", sort: 1 },
  { step_no: 2, key: "walkthrough", title: "Walkthrough", hint_text: "Walk the whole home with the checklist. Photos show rooms and supplies, never a resident.", sort: 2 },
  { step_no: 3, key: "caregiver_huddle", title: "Caregiver huddle", hint_text: "Huddle with the caregivers on shift. Keep it short and ask what they need.", sort: 3 },
  { step_no: 4, key: "encourage_and_train", title: "Encourage and train", hint_text: "Encourage and train on what you saw. Stay within your allowed time.", sort: 4 },
  { step_no: 5, key: "write_and_send", title: "Write it down and send", hint_text: "Write it down and send it before you leave. Your notes help the next visit.", sort: 5 },
];
export const MOCK_STEPS = MOCK_STEP_ROWS;

const PICKER_CODES = ["licensing_visit", "resident_emergency_awol", "staff_shortage", "other"];
const isBlank = (t) => /^[\s ]*$/.test(String(t ?? "")); // the database counts U+00A0 as blank too
const PACIFIC = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" });
const pacificDate = (ms) => PACIFIC.format(new Date(ms));

const fresh = () => ({
  homeCount: 3, grace: 5, enforce: true, skewMs: 0,
  arrivalMs: null, departureMs: null, reason: null, forceOver: null, lateReason: false, snap: null,
  steps: {}, calls: [], answers: {}, noVisit: false, failNext: null, failAlways: new Set(), hangNext: null, practiceIds: new Set(),
});
const state = fresh();

/** Test helpers (mock only): they stand in for the database. */
export const __mock = {
  reset() { Object.assign(state, fresh()); },
  setHomeCount(n) { state.homeCount = n; },
  setGrace(n) { state.grace = n; },
  setEnforce(b) { state.enforce = b; },
  setSkewMs(n) { state.skewMs = n; }, // server clock minus device clock
  forceOver(v) { state.forceOver = v; }, // true / false overrides the server's own over answer; null = compute it
  failNext(name) { state.failNext = name; },
  failAlways(name, on = true) { if (on) state.failAlways.add(name); else state.failAlways.delete(name); }, // every call to `name` fails until turned off
  noVisit(on = true) { state.noVisit = on; }, // a REAL walkthrough with no visit row (arrival stamped before the migration): visit_get / step_mark / set_over_reason answer no_visit, and check-out is not checked
  answerAlways(name, result) { if (result) state.answers[name] = result; else delete state.answers[name]; }, // `name` answers this exact result every time (e.g. a 42501 as the seam reports it)
  markPractice(id) { state.practiceIds.add(id); }, // this walkthrough id is a Practice walkthrough (walkthrough_start with no facility)
  hangNext(name) { state.hangNext = name; }, // the next call to `name` never answers (a call with no signal that never times out)
  tick() { return ++seqNo; }, // a shared clock so a test can order these calls against its other mocks'
  calls: () => state.calls.slice(),
  stepRows: () => structuredClone(state.steps),
  storedReason: () => (state.reason ? { ...state.reason } : null),
  visitFacts: () => ({ lateReason: state.lateReason, departureMs: state.departureMs }),
  /** The arrival stamp created the visit (trg_walkthrough_visit_arrival). */
  // Home count, grace and the guide switch are snapshotted here and never rewritten (the database freezes them), so a later change moves nothing.
  onArrival(ms) { if (state.arrivalMs == null) { state.arrivalMs = ms; state.snap = { homeCount: state.homeCount, grace: state.grace, enforce: state.enforce }; } },
  /**
   * The departure stamp (trg_walkthrough_visit_departure). Returns the trigger's message when it refuses (22023), or null after it has stamped the
   * visit. Late check-out (a later Pacific date) sets forgot_to_check_out itself and never refuses.
   */
  onDeparture(ms) {
    if (state.arrivalMs == null || state.noVisit) return null;
    if (pacificDate(ms) > pacificDate(state.arrivalMs)) { state.departureMs = ms; state.lateReason = true; state.reason = { code: "forgot_to_check_out", text: state.reason?.text ?? null }; return null; }
    if (state.snap.enforce && isOver(ms)) {
      if (!state.reason) return "Choose a reason before you check out. You are over your allowed time.";
      if (state.reason.code === "other" && isBlank(state.reason.text)) return "Add a few words for “other” before you check out.";
    }
    state.departureMs = ms;
    return null;
  },
};

const serverNow = () => Date.now() + state.skewMs;
const homes = () => Math.max(1, Math.floor(Number(state.snap?.homeCount ?? state.homeCount) || 0)); // a count of 0 is treated as 1
// The server's integer rule: elapsed * homes > (360 + grace * homes) minutes, with no division.
function isOver(endMs) {
  if (state.forceOver != null) return state.forceOver;
  return Math.max(0, endMs - state.arrivalMs) * homes() > (360 + state.snap.grace * homes()) * 60000;
}

let seqNo = 0;
function record(name, args) { state.calls.push({ name, args, seq: ++seqNo }); }
function maybeFail(name) {
  if (state.answers[name]) return { ...state.answers[name] };
  if (state.failAlways.has(name)) return { ok: false, code: "unavailable", error: "Not available yet." };
  if (state.failNext === name) { state.failNext = null; return { ok: false, code: "unavailable", error: "Not available yet." }; }
  return null;
}
function maybeHang(name) {
  if (state.hangNext === name) { state.hangNext = null; return new Promise(() => {}); }
  return null;
}
const noVisit = { ok: false, code: "no_visit", error: "There is no visit for this walkthrough yet." };

/**
 * visit_get(p_walkthrough_id). One visit row per REAL walkthrough, created by the arrival stamp, so before the arrival the answer is no_visit.
 * Returns { ok, practice:false, visit:{ id, walkthrough_id, arrival_at, server_now, home_count, allowed_minutes, grace_minutes, enforce,
 * minutes_so_far, actual_minutes, elapsed_microseconds, over, closed, no_checkout, late_checkout, minutes_reliable, reason_code, reason_text,
 * arrival_skipped, departure_skipped, arrival_location, departure_location, steps } }. over = live against server_now while open, stored once closed.
 * A PRACTICE walkthrough answers { ok, practice:true, home_count, allowed_minutes, grace_minutes, enforce, server_now } at the top level and stores nothing.
 */
export async function visitGet({ walkthroughId }) {
  record("visitGet", { walkthroughId });
  const h = maybeHang("visitGet"); if (h) return h;
  const f = maybeFail("visitGet"); if (f) return f;
  if (state.practiceIds.has(walkthroughId)) {
    // Practice walkthrough: the real counts, nothing stored (no id, no over, no steps). Home count, allowed time and grace are the overseer's real ones.
    return { ok: true, practice: true, home_count: state.homeCount, allowed_minutes: 360 / Math.max(1, Math.floor(Number(state.homeCount) || 0)), grace_minutes: state.grace, enforce: state.enforce, server_now: new Date(serverNow()).toISOString() };
  }
  if (state.arrivalMs == null || state.noVisit) return { ...noVisit };
  const closed = state.departureMs != null;
  const now = serverNow();
  const end = closed ? state.departureMs : now;
  const elapsedMs = Math.max(0, end - state.arrivalMs);
  const late = closed && pacificDate(state.departureMs) > pacificDate(state.arrivalMs);
  return {
    ok: true, practice: false,
    visit: {
      id: `mock-visit-${walkthroughId}`, walkthrough_id: walkthroughId,
      arrival_at: new Date(state.arrivalMs).toISOString(), server_now: new Date(now).toISOString(),
      home_count: state.snap.homeCount, allowed_minutes: 360 / homes(), grace_minutes: state.snap.grace, enforce: state.snap.enforce,
      minutes_so_far: elapsedMs / 60000, actual_minutes: closed ? elapsedMs / 60000 : null, elapsed_microseconds: closed ? elapsedMs * 1000 : null,
      over: isOver(end), closed, no_checkout: !closed && pacificDate(now) > pacificDate(state.arrivalMs), late_checkout: late, minutes_reliable: !late,
      reason_code: state.reason?.code ?? null, reason_text: state.reason?.text ?? null,
      arrival_skipped: false, departure_skipped: false,
      arrival_location: { result: null, lat: null, lng: null, accuracy_m: null, at: null }, departure_location: { result: null, lat: null, lng: null, accuracy_m: null, at: null },
      steps: Object.values(state.steps),
    },
  };
}

/** visit_steps_get(): { ok, steps:[{ step_no, key, title, hint_text, sort }] }. Callers: overseers and leadership. */
export async function visitStepsGet() {
  record("visitStepsGet", {});
  const f = maybeFail("visitStepsGet"); if (f) return f;
  return { ok: true, steps: MOCK_STEP_ROWS.map((r) => ({ ...r })) };
}

/**
 * visit_step_mark(p_walkthrough_id, p_step_no 1..5, p_action 'start'|'end', p_client_time, p_queued). Server time is stored, first stamp wins.
 * This screen never queues, so p_queued is never sent (the database default, false, applies).
 * codes: no_visit, invalid_value, step_not_started, already_submitted, cancelled.
 */
export async function visitStepMark({ walkthroughId, stepNo, action, clientTimeMs }) {
  record("visitStepMark", { walkthroughId, stepNo, action, clientTimeMs });
  const h = maybeHang("visitStepMark"); if (h) return h;
  const f = maybeFail("visitStepMark"); if (f) return f;
  if (state.arrivalMs == null || state.noVisit) return { ...noVisit };
  if (!Number.isInteger(stepNo) || stepNo < 1 || stepNo > 5 || !["start", "end"].includes(action)) return { ok: false, code: "invalid_value", error: "That step or action is not valid." };
  const row = state.steps[stepNo] || (state.steps[stepNo] = { step_no: stepNo, started_at: null, ended_at: null, started_synced_late: false, ended_synced_late: false });
  if (action === "start") { row.started_at ??= new Date(serverNow()).toISOString(); }
  else {
    if (!row.started_at) return { ok: false, code: "step_not_started", error: "Start this step before you end it." };
    row.ended_at ??= new Date(serverNow()).toISOString();
  }
  return { ok: true, step: { ...row } };
}

/**
 * visit_set_over_reason(p_walkthrough_id, p_reason_code, p_reason_text). Four picker codes only; call it BEFORE the departure is stamped.
 * codes: invalid_value, reason_text_required, no_arrival, already_checked_out, no_visit.
 */
export async function visitSetOverReason({ walkthroughId, reasonCode, reasonText = null }) {
  record("visitSetOverReason", { walkthroughId, reasonCode, reasonText });
  const f = maybeFail("visitSetOverReason"); if (f) return f;
  if (state.arrivalMs == null || state.noVisit) return { ...noVisit };
  if (state.departureMs != null) return { ok: false, code: "already_checked_out", error: "This visit is already checked out." };
  if (!PICKER_CODES.includes(reasonCode)) return { ok: false, code: "invalid_value", error: "Choose one of the listed reasons." };
  if (reasonCode === "other" && isBlank(reasonText)) return { ok: false, code: "reason_text_required", error: "Add a few words for “other”." };
  state.reason = { code: reasonCode, text: reasonText };
  return { ok: true };
}

// ---- DORMANT: no counterpart in Visit-DB's block ("NOT IN THIS MIGRATION: step tasks"). Kept behind CLOSE_STEP_TASKS_ON_NEXT (visitLogic.js). ----

/** Closes one step's task. `step` is 1-based. Never called for the walkthrough step by "Next step". */
export async function visitCloseStepTask({ visitId, step }) {
  record("visitCloseStepTask", { visitId, step });
  const f = maybeFail("visitCloseStepTask"); if (f) return f;
  return { ok: true, step };
}

/** Closes the walkthrough step's task. Called only after the walkthrough is submitted. */
export async function visitCloseWalkthroughTask({ visitId }) {
  record("visitCloseWalkthroughTask", { visitId });
  const f = maybeFail("visitCloseWalkthroughTask"); if (f) return f;
  return { ok: true, step: 2 };
}
