// Pure rules for the guided visit (SLICE2 contract v1.5 section 10, addenda V1 to V3, as locked by Troy). No React, no network, testable in node.
//
//   One clock for the whole visit: arrival photo to departure photo. Travel is not counted.
//   Allowed minutes = 360 / (the overseer's number of active main homes).
//   Step times are GUIDES: amber when over, never a block. The clock never advances a step by itself.
//   A reason is required ONLY when the SERVER says the visit is over (visit_get "over", live against server_now), the guide switch is on, and it is
//   not a late check-out. It is saved BEFORE the departure is stamped and blocks only the departure step.

export const TOTAL_MINUTES_PER_DAY = 360;
// Default grace for the pure colouring/Practice-math helpers below when a caller passes none. The screen always passes the grace the server reported
// (a real visit's stored grace, or visit_get's grace_minutes for Practice); there is no fixed demo home count any more.
export const OVERRUN_GRACE_MINUTES = 5;

/**
 * Contract v1.5 section 10 V3 (line 273): "AFTER 12/7, NOT in the first build: (1) the five step tasks ...". For Monday this is false: "Next step"
 * only saves the step time and never closes a task or blocks. Turning it on again restores the task closing and the "not closed" block (the code
 * is kept, not deleted), and also the closing of the walkthrough step's task after the walkthrough is submitted.
 */
export const CLOSE_STEP_TASKS_ON_NEXT = false;

export const STEPS = [
  { key: "greeting", label: "Greeting" },
  { key: "walkthrough", label: "Walkthrough" },
  { key: "caregiver_huddle", label: "Caregiver huddle" },
  { key: "encourage_and_train", label: "Encourage and train" }, // key and title from Visit-DB (changes list, item 3)
  { key: "write_and_send", label: "Write it down and send" },
];
export const STEP_COUNT = STEPS.length;
export const WALKTHROUGH_STEP = 1; // zero-based index: the only step whose task is not closed by "Next step"

// Locked tables for the two common cases. Other counts scale from the 120-minute table.
const GUIDE_120 = [10, 45, 30, 20, 15];
const GUIDE_90 = [8, 34, 22, 15, 11];

/**
 * The overseer's number of active main homes -> allowed minutes (a number, possibly fractional), or null when the count is not a number.
 * Contract V1 (line 242): "a count of 0 is treated as 1". The SERVER computes and stores this for a real visit and the screen reads the stored value;
 * this function is used only for Practice (no stored visit) and by the tests of the rule.
 */
export function allowedMinutes(homeCount) {
  if (homeCount == null || homeCount === "") return null;
  const n = Number(homeCount);
  if (!Number.isFinite(n) || n < 0) return null;
  return TOTAL_MINUTES_PER_DAY / Math.max(1, Math.floor(n));
}

/**
 * visit_get's visit object as the screen needs it, or null when it is missing or unusable (the screen then says "Loading" and demands no reason).
 * Needs allowed_minutes > 0, grace_minutes >= 0, boolean enforce and boolean over; anything else is unusable (fails closed, visibly).
 * `steps` = [{ stepNo, startedMs, endedMs }] from visit_get's steps (empty when the visit has none).
 */
export function parseVisit(raw) {
  if (!raw || typeof raw !== "object") return null;
  const allowed = Number(raw.allowed_minutes), grace = Number(raw.grace_minutes);
  if (raw.allowed_minutes == null || raw.grace_minutes == null || !Number.isFinite(allowed) || allowed <= 0 || !Number.isFinite(grace) || grace < 0) return null;
  if (typeof raw.enforce !== "boolean" || typeof raw.over !== "boolean") return null;
  const hc = Number(raw.home_count);
  const sn = raw.server_now ? new Date(raw.server_now).getTime() : NaN;
  return {
    visitId: raw.id ?? null, allowed, grace, homeCount: Number.isFinite(hc) ? hc : null,
    enforce: raw.enforce, over: raw.over, closed: raw.closed === true, noCheckout: raw.no_checkout === true,
    lateCheckout: raw.late_checkout === true, minutesReliable: raw.minutes_reliable !== false, reasonCode: raw.reason_code ?? null,
    serverNowMs: Number.isFinite(sn) ? sn : null,
    steps: parseSteps(raw.steps),
    practice: false,
  };
}

function parseSteps(rows) {
  if (!Array.isArray(rows)) return [];
  return rows
    .map((r) => ({ stepNo: Number(r?.step_no), startedMs: toMs(r?.started_at), endedMs: toMs(r?.ended_at) }))
    .filter((r) => Number.isInteger(r.stepNo) && r.stepNo >= 1 && r.stepNo <= STEP_COUNT);
}

/**
 * visit_get on a PRACTICE walkthrough: { ok, practice:true, home_count, allowed_minutes, grace_minutes, enforce, server_now } at the top level (nothing
 * stored, so no id, no over, no steps). Same validation as parseVisit. Practice has no server "over", so `over` is false here and the Practice
 * screen decides locally with reasonRequired().
 */
export function parsePractice(res) {
  if (!res || res.practice !== true) return null;
  const allowed = Number(res.allowed_minutes), grace = Number(res.grace_minutes);
  if (res.allowed_minutes == null || res.grace_minutes == null || !Number.isFinite(allowed) || allowed <= 0 || !Number.isFinite(grace) || grace < 0) return null;
  if (typeof res.enforce !== "boolean") return null;
  const hc = Number(res.home_count);
  const sn = res.server_now ? new Date(res.server_now).getTime() : NaN;
  return {
    visitId: null, allowed, grace, homeCount: Number.isFinite(hc) ? hc : null, enforce: res.enforce, over: false, closed: false, noCheckout: false,
    lateCheckout: false, minutesReliable: true, reasonCode: null, serverNowMs: Number.isFinite(sn) ? sn : null, steps: [], practice: true,
  };
}

const PACIFIC_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" });
/** True when nowMs falls on a later Pacific calendar day than arrivalMs. Only a fallback for when visit_get cannot say (the server's no_checkout is the answer). */
export function isLaterPacificDay(arrivalMs, nowMs) {
  if (!Number.isFinite(arrivalMs) || !Number.isFinite(nowMs)) return false;
  return PACIFIC_DAY.format(new Date(nowMs)) > PACIFIC_DAY.format(new Date(arrivalMs));
}

/**
 * Where a reload mid-visit puts her: the FIRST step (1..5, in order) with no recorded end, as a zero-based index. All five ended -> STEP_COUNT, which
 * means check-out. A step with no row at all has no end. Steps whose end was lost (no signal) pull her back to that earlier step.
 */
export function resumeStepIndex(steps) {
  const rows = Array.isArray(steps) ? steps : [];
  for (let n = 1; n <= STEP_COUNT; n++) {
    const row = rows.find((r) => r.stepNo === n);
    if (!row || row.endedMs == null) return n - 1;
  }
  return STEP_COUNT;
}

/**
 * Is a reason needed before the departure is stamped? The SERVER decides: over (live against server_now), guide switch on, and not a later-day
 * check-out (the database sets forgot_to_check_out itself and asks for no reason). No minutes are calculated here.
 */
export function reasonNeeded(visit) {
  return !!visit && visit.enforce === true && visit.over === true && !visit.noCheckout;
}

/** Step guide minutes (5 whole numbers) for an allowed time. 120 and 90 use the locked tables; others scale proportionally, rounded, remainder to the last step. */
export function stepGuides(allowed) {
  const a = Number(allowed);
  if (!Number.isFinite(a) || a <= 0) return null;
  const total = Math.round(a);
  if (total === 120) return [...GUIDE_120];
  if (total === 90) return [...GUIDE_90];
  const firstFour = GUIDE_120.slice(0, 4).map((g) => Math.round((g * total) / 120));
  const last = total - firstFour.reduce((s, x) => s + x, 0);
  return [...firstFour, last];
}

const MS_PER_MIN = 60000;

/** Whole-visit elapsed minutes (fractional). Running until departure is stamped, then fixed. Missing arrival -> 0. */
export function elapsedMinutes({ arrivalMs, departureMs = null, nowMs }) {
  if (!Number.isFinite(arrivalMs)) return 0;
  const end = Number.isFinite(departureMs) ? departureMs : nowMs;
  if (!Number.isFinite(end)) return 0;
  return Math.max(0, (end - arrivalMs) / MS_PER_MIN);
}

/** Server ISO timestamp -> ms, or null. */
export function toMs(iso) {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  return Number.isFinite(t) ? t : null;
}

/**
 * Offset (server minus device, ms) measured when the arrival is saved. The server stamped the arrival somewhere between the moment the
 * request left (sentMs) and the moment the answer came back (receivedMs), so the best estimate of "device time at the stamp" is the midpoint.
 * Add the offset to Date.now() to read server time on this device. Any missing or non-finite input gives 0 (trust the device clock).
 */
export function clockOffsetMs({ serverMs, sentMs, receivedMs }) {
  if (![serverMs, sentMs, receivedMs].every(Number.isFinite) || receivedMs < sentMs) return 0;
  return serverMs - (sentMs + receivedMs) / 2;
}

/** Device clock reading corrected to server time. */
export function serverNowMs(deviceMs, offsetMs = 0) {
  return deviceMs + (Number.isFinite(offsetMs) ? offsetMs : 0);
}

/** "H:MM:SS" or "M:SS" for a clock face. */
export function formatClock(minutes) {
  const secs = Math.max(0, Math.floor(Number(minutes || 0) * 60));
  const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60;
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  return `${h > 0 ? `${h}:` : ""}${mm}:${String(s).padStart(2, "0")}`;
}

/** Whole-visit state for COLOURING only: 'ok' | 'over' (past allowed) | 'overrun' (past allowed + grace). Never blocks and never decides a reason. */
export function visitState(elapsed, allowed, grace = OVERRUN_GRACE_MINUTES) {
  if (allowed == null) return "ok";
  if (elapsed > allowed + grace) return "overrun";
  if (elapsed > allowed) return "over";
  return "ok";
}

/** A step is amber when it has run past its guide. Never blocks anything. */
export function stepState(stepElapsedMin, guideMin) {
  if (!Number.isFinite(guideMin)) return "ok";
  return stepElapsedMin > guideMin ? "over" : "ok";
}

/** Practice only: over allowed + grace, calculated here because Practice has no stored visit. A real visit uses reasonNeeded(). */
export function reasonRequired(elapsed, allowed, grace = OVERRUN_GRACE_MINUTES) {
  if (allowed == null) return false;
  return elapsed > allowed + grace;
}

export const OVERRUN_REASONS = [
  { value: "licensing_visit", label: "Licensing visit" },
  { value: "resident_emergency_awol", label: "Resident emergency or AWOL" }, // code from Visit-DB
  { value: "staff_shortage", label: "Staff shortage" },
  { value: "other", label: "Other" },
];

/** Is a reason complete? A picked reason is enough, except "other", which needs typed text. Typed text is optional for the other three. */
export function reasonComplete(reason) {
  if (!reason || !OVERRUN_REASONS.some((r) => r.value === reason.value)) return false;
  if (reason.value === "other") return String(reason.text || "").trim().length > 0;
  return true;
}

/** What stops the departure step, or null: a reason is needed and not complete. Step times never block anything. */
export function reasonBlocker(needed, reason) {
  if (needed && !reasonComplete(reason)) return "This visit went over your allowed time. Pick a reason before you check out.";
  return null;
}
/** Practice only (no stored visit): the same blocker, with the needed-test calculated locally. */
export function checkoutBlocker({ elapsed, allowed, grace = OVERRUN_GRACE_MINUTES, reason }) {
  return reasonBlocker(reasonRequired(elapsed, allowed, grace), reason);
}

/**
 * "Next step": does it close the step's task? Every step except the walkthrough step. The walkthrough task closes only when the walkthrough
 * is submitted (which the server allows only after the departure photo), so it is closed separately at the end.
 */
export function nextStepClosesTask(stepIndex) {
  return stepIndex !== WALKTHROUGH_STEP;
}

/** The step the Next button moves to; null on the last step (it hands over to check-out instead). */
export function nextStepIndex(stepIndex) {
  return stepIndex >= 0 && stepIndex < STEP_COUNT - 1 ? stepIndex + 1 : null;
}

/** Tip text for a step from visit_steps_get rows [{ step_no, key, title, hint_text, sort }] (step_no is 1-based), or "". */
export function hintFor(steps, stepIndex) {
  const row = (steps || []).find((h) => Number(h.step_no) === stepIndex + 1);
  return row && row.hint_text ? String(row.hint_text) : "";
}

/** Display text for a minutes value: whole minutes, never "72.0". */
export function minutesLabel(m) {
  if (m == null || !Number.isFinite(Number(m))) return "";
  const r = Math.round(Number(m));
  return `${r} min`;
}

// ---- reload survival: a visit is a 2 hour thing on a phone ------------------------------------------------------------
export const sessionKey = (facilityId, isPractice) => `overseer-visit:${isPractice ? "practice" : facilityId || "none"}`;
export function saveSession(storage, key, state) {
  try { storage?.setItem(key, JSON.stringify(state)); } catch { /* ignore */ }
}
export function loadSession(storage, key) {
  try { const raw = storage?.getItem(key); return raw ? JSON.parse(raw) : null; } catch { return null; }
}
export function clearSession(storage, key) {
  try { storage?.removeItem(key); } catch { /* ignore */ }
}
