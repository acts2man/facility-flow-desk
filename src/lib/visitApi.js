// Guided visit data calls (SLICE2 contract v1.5 section 10).
//
// *** THIS FILE IS A MOCK. *** The visit-database chat's interface block has not arrived, so none of these functions talks to Supabase.
// Function names, arguments and answer shapes below are this chat's GUESS at that interface. When the real block arrives, replace the bodies
// (keep the exports and the { ok, ... } / { ok:false, error } shape) and GuidedVisit.jsx does not change. `VISIT_API_IS_MOCK` flips to false then.
//
// Practice mode never calls the writers (startVisit, closeStepTask, saveOverrunReason): "Practice shows the clock and stores nothing".
// The readers (myHomes, hints) are fine in practice.

export const VISIT_API_IS_MOCK = true;

// Placeholder hint text, one per step (the real text comes from the hints table). Step 4 says "your allowed time" and never a number,
// because the allowed time differs per overseer.
export const MOCK_HINTS = [
  { step: 1, text: "Greet the caregivers and residents. Say why you are here today." },
  { step: 2, text: "Walk the whole home with the checklist. Photos show rooms and supplies, never a resident." },
  { step: 3, text: "Huddle with the caregivers on shift. Keep it short and ask what they need." },
  { step: 4, text: "Coach and train on what you saw. Stay within your allowed time." },
  { step: 5, text: "Write it down and send it before you leave. Your notes help the next visit." },
];

const state = { homeCount: 3, grace: 5, calls: [], failNext: null, hangNext: null, visits: {} };

/** Test helpers (mock only). */
export const __mock = {
  reset() { state.homeCount = 3; state.grace = 5; state.calls = []; state.failNext = null; state.hangNext = null; state.visits = {}; },
  setHomeCount(n) { state.homeCount = n; },
  setGrace(n) { state.grace = n; },
  failNext(name) { state.failNext = name; },
  hangNext(name) { state.hangNext = name; }, // the next call to `name` never answers (a call with no signal that never times out)
  calls: () => state.calls.slice(),
};

function record(name, args) { state.calls.push({ name, args }); }
function maybeHang(name) {
  if (state.hangNext === name) { state.hangNext = null; return new Promise(() => {}); }
  return null;
}
function maybeFail(name) {
  if (state.failNext === name) { state.failNext = null; return { ok: false, error: "Not available yet." }; }
  return null;
}

/** overseer__my_homes(): the overseer's active main homes. Allowed minutes come from `count`. */
export async function visitMyHomes() {
  record("visitMyHomes", {});
  const f = maybeFail("visitMyHomes"); if (f) return f;
  const n = state.homeCount;
  return { ok: true, count: n, homes: Array.from({ length: n }, (_, i) => ({ facility_id: `mock-home-${i + 1}` })) };
}

/** The hints table: [{ step (1-based), text }]. */
export async function visitHints() {
  record("visitHints", {});
  const f = maybeFail("visitHints"); if (f) return f;
  return { ok: true, hints: MOCK_HINTS.map((h) => ({ ...h })) };
}

/**
 * Opens (or reads back) the visit row for a walkthrough. Real homes only. The SERVER computes allowed minutes (360 / home count, a count of 0
 * treated as 1) at arrival and STORES them with the home count and the grace, so a later change never rewrites a stored visit. The mock does the
 * same: it computes once per walkthrough and then returns the stored values unchanged.
 */
export async function visitStart({ walkthroughId }) {
  record("visitStart", { walkthroughId });
  const f = maybeFail("visitStart"); if (f) return f;
  if (!state.visits[walkthroughId]) {
    const n = Math.max(1, Math.floor(Number(state.homeCount) || 0));
    state.visits[walkthroughId] = { visit_id: `mock-visit-${walkthroughId}`, allowed_minutes: 360 / n, home_count: state.homeCount, grace_minutes: state.grace };
  }
  return { ok: true, visit: { ...state.visits[walkthroughId] } };
}

/** Saves one step's time when she taps Next step. `step` is 1-based; `phoneTimeMs` is the phone's own time (the server stamps its receive time). */
export async function visitStepMark({ visitId, step, phoneTimeMs }) {
  record("visitStepMark", { visitId, step, phoneTimeMs });
  const h = maybeHang("visitStepMark"); if (h) return h;
  const f = maybeFail("visitStepMark"); if (f) return f;
  return { ok: true, step };
}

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

/** The over-run reason, saved at check-out. `reason` is one of OVERRUN_REASONS values. */
export async function visitSaveOverrunReason({ visitId, reason, text, elapsedMinutes, allowedMinutes }) {
  record("visitSaveOverrunReason", { visitId, reason, text, elapsedMinutes, allowedMinutes });
  const f = maybeFail("visitSaveOverrunReason"); if (f) return f;
  return { ok: true };
}
