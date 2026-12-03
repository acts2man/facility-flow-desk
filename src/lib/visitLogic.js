// Pure rules for the guided visit (SLICE2 contract v1.5 section 10, addenda V1 to V3, as locked by Troy). No React, no network, testable in node.
//
//   One clock for the whole visit: arrival photo to departure photo. Travel is not counted.
//   Allowed minutes = 360 / (the overseer's number of active main homes).
//   Step times are GUIDES: amber when over, never a block. The clock never advances a step by itself.
//   A reason is required ONLY when the whole visit is over allowed + 5 minutes, and it blocks only the final check-out screen.

export const TOTAL_MINUTES_PER_DAY = 360;
// Grace used ONLY where there is no stored visit (the Practice home). A real visit carries its own grace, stored by the server.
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
  { key: "huddle", label: "Caregiver huddle" },
  { key: "encourage_and_train", label: "Coach and train" }, // key set by Visit-DB; the on-screen label is still open (contract line 245 says coach, the V2 headline says encourage)
  { key: "write_up", label: "Write it down and send" },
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
 * The stored visit row as the screen needs it, or null when it is missing or unusable (the screen then says "Loading" and demands no reason).
 * Accepts { visit_id, allowed_minutes, home_count, grace_minutes }. Allowed must be a positive number; grace a number of 0 or more.
 */
export function parseVisit(raw) {
  if (!raw || typeof raw !== "object") return null;
  const allowed = Number(raw.allowed_minutes), grace = Number(raw.grace_minutes);
  if (raw.allowed_minutes == null || raw.grace_minutes == null || !Number.isFinite(allowed) || allowed <= 0 || !Number.isFinite(grace) || grace < 0) return null;
  const hc = Number(raw.home_count);
  return { visitId: raw.visit_id ?? null, allowed, grace, homeCount: Number.isFinite(hc) ? hc : null };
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

/** Whole-visit state for colouring: 'ok' | 'over' (past allowed) | 'overrun' (past allowed + 5, a reason will be needed). Never blocks. */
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

/** The ONE rule for needing a reason: the whole visit is over allowed + 5 minutes. Exactly allowed + 5 is not over. */
export function reasonRequired(elapsed, allowed, grace = OVERRUN_GRACE_MINUTES) {
  if (allowed == null) return false;
  return elapsed > allowed + grace;
}

export const OVERRUN_REASONS = [
  { value: "licensing_visit", label: "Licensing visit" },
  { value: "resident_emergency", label: "Resident emergency or AWOL" },
  { value: "staff_shortage", label: "Staff shortage" },
  { value: "other", label: "Other" },
];

/** Is a reason complete? A picked reason is enough, except "other", which needs typed text. Typed text is optional for the other three. */
export function reasonComplete(reason) {
  if (!reason || !OVERRUN_REASONS.some((r) => r.value === reason.value)) return false;
  if (reason.value === "other") return String(reason.text || "").trim().length > 0;
  return true;
}

/** What stops the final check-out (Finish) button, or null. Only the over-run reason can; step times never do. */
export function checkoutBlocker({ elapsed, allowed, grace = OVERRUN_GRACE_MINUTES, reason }) {
  if (reasonRequired(elapsed, allowed, grace) && !reasonComplete(reason)) {
    return "This visit went over your allowed time. Pick a reason before you finish.";
  }
  return null;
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

/** Hint text for a step from the hints rows [{ step, text }] (step is 1-based, as the contract numbers them), or "". */
export function hintFor(hints, stepIndex) {
  const row = (hints || []).find((h) => Number(h.step) === stepIndex + 1);
  return row && row.text ? String(row.text) : "";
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
