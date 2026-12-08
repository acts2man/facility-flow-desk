// TEST-ONLY stand-in for src/lib/visitApi.js. Tests swap it in with vi.mock("@/lib/visitApi", () => import("./visitApiMock")).
// Nothing in src/ outside __tests__ imports this file (visitApi.test.js checks that), so no mock path can run in production.
// It imitates the database as written in migrations 20261203183000 (walkthrough_visit) and 20261207043500 (walkthrough_pause_stop):
// one visit per real walkthrough created by the arrival stamp; visit_step_mark answers 'interrupted' while a pause or stop is open; the reason
// rule is a code from the list AND 20 to 500 trimmed characters with at least four different non-space characters, for every code;
// pause / stop / resume need a photo path OR a typed reason of at least 10 characters (never both); one stop per walkthrough.

export const VISIT_API_IS_MOCK = true;
export const NOT_AVAILABLE = "Not available yet.";
export const NO_ACCESS = "You do not have access to this.";

const STEP_ROWS = [
  { step_no: 1, key: "greeting", title: "Greeting", hint_text: "Greet the caregivers and residents. Say why you are here today.", sort: 1 },
  { step_no: 2, key: "walkthrough", title: "Walkthrough", hint_text: "Walk the whole home with the checklist.", sort: 2 },
  { step_no: 3, key: "caregiver_huddle", title: "Caregiver huddle", hint_text: "Huddle with the caregivers on shift.", sort: 3 },
  { step_no: 4, key: "encourage_and_train", title: "Encourage and train", hint_text: "Encourage and train on what you saw.", sort: 4 },
  { step_no: 5, key: "write_and_send", title: "Write it down and send", hint_text: "Write it down and send it before you leave.", sort: 5 },
];
export const MOCK_STEPS = STEP_ROWS;
const CODES = ["licensing_visit", "resident_emergency_awol", "staff_shortage", "other"];
const US_PER_MIN = 60000000;

const fresh = () => ({
  homeCount: 3, grace: 5, enforce: true, arrivalMs: null, departureMs: null, noVisit: false, over: false, noCheckout: false,
  activeUs: 0, pauseLeftUs: 3600 * 1000000, interruption: null, stopUsed: false, steps: {}, reason: null,
  practiceIds: new Set(), calls: [], failNext: new Set(), failAlways: new Set(), hangNext: null, nextId: 1, makeupTasks: 0,
});
const state = fresh();
let seqNo = 0;
export const tick = () => ++seqNo; // a shared clock so a test can order these calls against its other mocks'

export const __mock = {
  reset() { Object.assign(state, fresh()); },
  set(patch) { Object.assign(state, patch); },
  onArrival(ms) { if (state.arrivalMs == null) state.arrivalMs = ms; },
  onDeparture(ms) { state.departureMs = ms; },
  markPractice(id) { state.practiceIds.add(id); },
  failNext(name) { state.failNext.add(name); },
  failAlways(name, on = true) { if (on) state.failAlways.add(name); else state.failAlways.delete(name); },
  hangNext(name) { state.hangNext = name; },
  calls: () => state.calls.slice(),
  callNames: () => state.calls.map((c) => c.name),
  state: () => state,
  steps: () => structuredClone(state.steps),
  tick,
};

function record(name, args) { state.calls.push({ name, args, seq: ++seqNo }); }
function maybeFail(name) {
  if (state.failAlways.has(name)) return { ok: false, code: "unavailable", error: NOT_AVAILABLE };
  if (state.failNext.has(name)) { state.failNext.delete(name); return { ok: false, code: "unavailable", error: NOT_AVAILABLE }; }
  return null;
}
function maybeHang(name) { if (state.hangNext === name) { state.hangNext = null; return new Promise(() => {}); } return null; }
const noVisit = { ok: false, code: "no_visit", error: "This visit has not started. Record your arrival first." };
const trimLen = (t) => Array.from(String(t ?? "").trim()).length;
function reasonProblemCode(code, text) {
  if (!CODES.includes(code)) return { code: "reason_code_invalid", error: "Choose one of the reasons in the list." };
  const n = trimLen(text);
  if (n === 0) return { code: "reason_text_required", error: "Explain what happened (20 to 500 characters)." };
  if (n < 20) return { code: "reason_too_short", error: "Add a little more: the explanation needs at least 20 characters." };
  if (n > 500) return { code: "reason_too_long", error: "Keep the explanation to 500 characters or fewer." };
  if (new Set(String(text).toLowerCase().replace(/[\s ]/g, "")).size < 4) return { code: "reason_junk", error: "Write a real explanation in your own words, not repeated characters." };
  return null;
}
function evidenceOk(photoPath, skipReason) {
  const hasPhoto = !!photoPath, n = trimLen(skipReason);
  return hasPhoto ? !(n > 0) : n >= 10 && n <= 500;
}

export async function visitGet({ walkthroughId }) {
  record("visitGet", { walkthroughId });
  const h = maybeHang("visitGet"); if (h) return h;
  const f = maybeFail("visitGet"); if (f) return f;
  if (state.practiceIds.has(walkthroughId)) {
    return { ok: true, practice: true, home_count: state.homeCount, allowed_minutes: 360 / state.homeCount, grace_minutes: state.grace, enforce: state.enforce, server_now: new Date().toISOString() };
  }
  if (state.arrivalMs == null || state.noVisit) return { ...noVisit };
  const closed = state.departureMs != null;
  return {
    ok: true, practice: false,
    visit: {
      id: `visit-${walkthroughId}`, walkthrough_id: walkthroughId, arrival_at: new Date(state.arrivalMs).toISOString(), server_now: new Date().toISOString(),
      home_count: state.homeCount, allowed_minutes: 360 / state.homeCount, grace_minutes: state.grace, enforce: state.enforce,
      elapsed_microseconds: state.activeUs, minutes_so_far: state.activeUs / US_PER_MIN, over: state.over, closed, no_checkout: state.noCheckout, late_checkout: false,
      minutes_reliable: true, reason_code: state.reason?.code ?? null, reason_text: state.reason?.text ?? null,
      pause_allowance_left_microseconds: state.pauseLeftUs, interruption: state.interruption ? { ...state.interruption } : null, stop_used: state.stopUsed,
      steps: Object.values(state.steps),
    },
  };
}

export async function visitStepsGet() {
  record("visitStepsGet", {});
  const f = maybeFail("visitStepsGet"); if (f) return f;
  return { ok: true, steps: STEP_ROWS.map((r) => ({ ...r })) };
}

export async function visitStepMark({ walkthroughId, stepNo, action, clientTimeMs }) {
  record("visitStepMark", { walkthroughId, stepNo, action, clientTimeMs });
  const h = maybeHang("visitStepMark"); if (h) return h;
  const f = maybeFail("visitStepMark"); if (f) return f;
  if (state.arrivalMs == null || state.noVisit) return { ...noVisit };
  if (state.interruption) return { ok: false, code: "interrupted", error: `Your walkthrough is ${state.interruption.kind === "stop" ? "stopped" : "paused"}. Resume it first.` };
  const row = state.steps[stepNo] || (state.steps[stepNo] = { step_no: stepNo, started_at: null, ended_at: null });
  if (action === "start") row.started_at ??= new Date().toISOString();
  else {
    if (!row.started_at) return { ok: false, code: "step_not_started", error: "Start this step before you end it." };
    row.ended_at ??= new Date().toISOString();
  }
  return { ok: true, step: { ...row } };
}

export async function visitSetOverReason({ walkthroughId, reasonCode, reasonText = null }) {
  record("visitSetOverReason", { walkthroughId, reasonCode, reasonText });
  const f = maybeFail("visitSetOverReason"); if (f) return f;
  if (state.arrivalMs == null || state.noVisit) return { ...noVisit };
  if (state.departureMs != null) return { ok: false, code: "already_checked_out", error: "You have already checked out." };
  const p = reasonProblemCode(reasonCode, reasonText);
  // visit_set_over_reason folds "not in the list" and "over 500" into invalid_value (visit_interrupt keeps the longer codes)
  if (p) return { ok: false, ...p, code: p.code === "reason_code_invalid" || p.code === "reason_too_long" ? "invalid_value" : p.code };
  state.reason = { code: reasonCode, text: String(reasonText).trim() };
  return { ok: true };
}

export async function visitInterrupt({ walkthroughId, kind, reasonCode, reasonText, photoPath = null, skipReason = null }) {
  record("visitInterrupt", { walkthroughId, kind, reasonCode, reasonText, photoPath, skipReason });
  const f = maybeFail("visitInterrupt"); if (f) return f;
  if (state.practiceIds.has(walkthroughId)) return { ok: true, practice: true };
  if (!state.enforce) return { ok: false, code: "not_available", error: "Pause and stop are not available for this visit." };
  if (state.arrivalMs == null || state.noVisit) return { ...noVisit };
  if (state.departureMs != null) return { ok: false, code: "already_checked_out", error: "You have already checked out." };
  if (!["pause", "stop"].includes(kind)) return { ok: false, code: "invalid_value", error: "That is not a valid choice." };
  if (state.interruption) return { ok: false, code: "already_interrupted", error: "Your walkthrough is already paused or stopped." };
  if (kind === "stop" && state.stopUsed) return { ok: false, code: "stop_already_used", error: "This walkthrough has already been stopped once." };
  const p = reasonProblemCode(reasonCode, reasonText);
  if (p) return { ok: false, ...p };
  if (!evidenceOk(photoPath, skipReason)) return { ok: false, code: "photo_or_reason", error: "Add a photo, or write at least 10 characters about why there is none (not both)." };
  state.interruption = { id: `int-${state.nextId++}`, kind, started_at: new Date().toISOString() };
  if (kind === "stop") state.makeupTasks += 1;
  return { ok: true, replayed: false, interruption: { ...state.interruption }, makeup_task_id: kind === "stop" ? "makeup-1" : null, pause_allowance_left_microseconds: state.pauseLeftUs };
}

export async function visitResume({ walkthroughId, photoPath = null, skipReason = null }) {
  record("visitResume", { walkthroughId, photoPath, skipReason });
  const f = maybeFail("visitResume"); if (f) return f;
  if (state.practiceIds.has(walkthroughId)) return { ok: true, practice: true };
  if (!state.interruption) return { ok: false, code: "not_interrupted", error: "Your walkthrough is not paused or stopped." };
  if (!evidenceOk(photoPath, skipReason)) return { ok: false, code: "photo_or_reason", error: "Add a photo, or write at least 10 characters about why there is none (not both)." };
  if (state.interruption.kind === "stop") state.stopUsed = true;
  const ended = { ...state.interruption, ended_at: new Date().toISOString() };
  state.interruption = null;
  return { ok: true, replayed: false, interruption: ended, pause_allowance_left_microseconds: state.pauseLeftUs };
}
