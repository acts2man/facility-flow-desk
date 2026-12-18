// Pure rules for the guided visit. No React, no network, testable in node.
// Ported from PR #1386 and adapted to main (migrations 20261203183000 walkthrough_visit and 20261207043500 walkthrough_pause_stop).
//
//   One clock for the whole visit: arrival photo to departure photo. Travel is not counted.
//   Allowed minutes = 360 / (the overseer's number of active main homes, counted as at least 3), so never more than 2 hours: four homes = 90,
//   three or fewer = 120 (owner decision 2026-12-18). The SERVER stores it and the grace (rule visit_grace_minutes).
//   The clock counts ACTIVE time: wall time minus a stop (in full) minus the excused part of a pause (at most 60 minutes in all; time past
//   that counts again). The server does that arithmetic; this file only extends the last answer forward between reads.
//   Step times are GUIDES: amber when over, never a block. The clock never advances a step by itself.
//   A reason (pick-list code AND a typed explanation, 20 to 500 characters) is required ONLY when the SERVER says the visit is over
//   (visit_get "over"), the guide switch was on at arrival (enforce), and it is not a late check-out. The rule itself lives in
//   overseerOverReason.js (the screen) and walkthrough_visit__reason_problem (the database); this file does not repeat it.
//
// REMOVED from #1386 on purpose: the old session store (main keeps ONE draft per person + home + week, see overseerWalkthroughLogic.js),
// its own reason picker and "typed text optional" rule, and the dormant step-task closing (Troy, 2026-12-08: the five steps ship as timed
// checkpoints with no step tasks; step tasks are a follow-up PR with a migration, see docs/GUIDED_VISIT.md).
import { MIN_SKIP_REASON_CHARS, MAX_SKIP_REASON_CHARS } from "@/lib/stampLogic";
import { reasonProblem } from "@/lib/overseerOverReason";

export const TOTAL_MINUTES_PER_DAY = 360;
// Used only by the pure colouring helpers when a caller passes no grace. The screen always passes the grace the server reported.
export const OVERRUN_GRACE_MINUTES = 5;
/** The excused pause cap, in milliseconds (the database's walkthrough_visit__pause_cap_us is 3,600,000,000 microseconds). */
export const PAUSE_CAP_MS = 60 * 60000;

export const STEPS = [
  { key: "greeting", label: "Greeting" },
  { key: "walkthrough", label: "Walkthrough" },
  { key: "caregiver_huddle", label: "Caregiver huddle" },
  { key: "encourage_and_train", label: "Encourage and train" }, // key and title from the database
  { key: "write_and_send", label: "Write it down and send" },
];
export const STEP_COUNT = STEPS.length;
export const WALKTHROUGH_STEP = 1; // zero-based index of the step that holds the checklist

// Guide minutes. 120 is Troy's table; 90 was confirmed by Troy 2026-12-08. Other counts scale from the 120 table.
const GUIDE_120 = [10, 45, 30, 20, 15];
const GUIDE_90 = [8, 34, 22, 15, 11];

/** Homes are counted as at least this many, so a visit is never allowed more than 2 hours (migration 20261218171500). */
export const MIN_COUNTED_HOMES = 3;

/**
 * The overseer's number of active main homes -> allowed minutes (a number, possibly fractional), or null when the count is not a number.
 * The SERVER computes and stores this for a real visit; the screen uses it only for the visit plan shown before the clock starts.
 */
export function allowedMinutes(homeCount) {
  if (homeCount == null || homeCount === "") return null;
  const n = Number(homeCount);
  if (!Number.isFinite(n) || n < 0) return null;
  return TOTAL_MINUTES_PER_DAY / Math.max(MIN_COUNTED_HOMES, Math.floor(n));
}

/** "2 hours", "1 hour 30 minutes", "45 minutes"; "" for no number. Used in the visit plan. */
export function durationLabel(m) {
  if (m == null || m === "" || !Number.isFinite(Number(m))) return "";
  const t = Math.round(Number(m));
  const h = Math.floor(t / 60), r = t % 60;
  const hs = h ? `${h} ${h === 1 ? "hour" : "hours"}` : "";
  const ms = r ? `${r} ${r === 1 ? "minute" : "minutes"}` : "";
  return [hs, ms].filter(Boolean).join(" ") || "0 minutes";
}

// What each part of the visit is for, in one plain line (shortened from the step hints in overseer_visit_step).
const PLAN_TEXT = {
  greeting: "Say hello to the residents and caregivers. Let them know you will check the home first and catch up with them after.",
  walkthrough: "Go through the home section by section on the map. Mark what you see and take photos of anything that needs work.",
  caregiver_huddle: "Sit down with the caregiver and go over what you found. Praise what is going well and agree on what they will take care of.",
  encourage_and_train: "Coach one or two skills. Show how it should look, let the caregiver practice, and encourage them.",
  write_and_send: "Choose who fixes each item, print the caregiver list, take your departure photo and send the walkthrough.",
};

/**
 * The visit plan shown before the clock starts: the five parts with their guide minutes for this allowed time (null minutes when the allowed time
 * is not known). The minutes are a guide only; the screen never moves her on or stops her.
 */
export function visitPlan(allowed) {
  const g = stepGuides(allowed);
  return STEPS.map((s, i) => ({ key: s.key, label: s.label, minutes: g ? g[i] : null, text: PLAN_TEXT[s.key] }));
}

/** Server ISO timestamp -> ms, or null. */
export function toMs(iso) {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  return Number.isFinite(t) ? t : null;
}

function parseSteps(rows) {
  if (!Array.isArray(rows)) return [];
  return rows
    .map((r) => ({ stepNo: Number(r?.step_no), startedMs: toMs(r?.started_at), endedMs: toMs(r?.ended_at) }))
    .filter((r) => Number.isInteger(r.stepNo) && r.stepNo >= 1 && r.stepNo <= STEP_COUNT);
}

function parseInterruption(raw) {
  if (!raw || typeof raw !== "object") return null;
  const kind = raw.kind === "stop" ? "stop" : raw.kind === "pause" ? "pause" : null;
  if (!kind) return null;
  return { id: raw.id ?? null, kind, startedMs: toMs(raw.started_at) };
}

/**
 * visit_get's visit object as the screen needs it, or null when it is missing or unusable (the screen then says "Loading" and demands no reason).
 * Needs allowed_minutes > 0, grace_minutes >= 0, boolean enforce and boolean over; anything else is unusable (fails closed, visibly).
 * `activeMs` is the ACTIVE time at `serverNowMs` (pauses and stops already taken out by the database).
 */
export function parseVisit(raw) {
  if (!raw || typeof raw !== "object") return null;
  const allowed = Number(raw.allowed_minutes), grace = Number(raw.grace_minutes);
  if (raw.allowed_minutes == null || raw.grace_minutes == null || !Number.isFinite(allowed) || allowed <= 0 || !Number.isFinite(grace) || grace < 0) return null;
  if (typeof raw.enforce !== "boolean" || typeof raw.over !== "boolean") return null;
  const hc = Number(raw.home_count);
  const sn = raw.server_now ? new Date(raw.server_now).getTime() : NaN;
  const us = raw.elapsed_microseconds != null ? Number(raw.elapsed_microseconds) : raw.minutes_so_far != null ? Number(raw.minutes_so_far) * 60000000 : NaN;
  const left = raw.pause_allowance_left_microseconds != null ? Number(raw.pause_allowance_left_microseconds) / 1000 : PAUSE_CAP_MS;
  return {
    visitId: raw.id ?? null, allowed, grace, homeCount: Number.isFinite(hc) ? hc : null,
    enforce: raw.enforce, over: raw.over, closed: raw.closed === true, noCheckout: raw.no_checkout === true,
    lateCheckout: raw.late_checkout === true, minutesReliable: raw.minutes_reliable !== false, reasonCode: raw.reason_code ?? null,
    reasonText: raw.reason_text ?? null,
    arrivalMs: toMs(raw.arrival_at), departureMs: toMs(raw.departure_at),
    serverNowMs: Number.isFinite(sn) ? sn : null,
    activeMs: Number.isFinite(us) ? us / 1000 : null,
    pauseLeftMs: Number.isFinite(left) ? Math.max(0, left) : PAUSE_CAP_MS,
    interruption: parseInterruption(raw.interruption),
    stopUsed: raw.stop_used === true,
    steps: parseSteps(raw.steps),
    practice: false,
  };
}

/**
 * visit_get on a PRACTICE walkthrough: { ok, practice:true, home_count, allowed_minutes, grace_minutes, enforce, server_now } at the top level (the
 * database stores nothing, so no id, no over, no steps, no interruption). Same validation as parseVisit. Practice pause and stop are simulated on
 * the screen (see practiceActiveMinutes) and the screen decides "over" itself with reasonRequired().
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
    lateCheckout: false, minutesReliable: true, reasonCode: null, reasonText: null, arrivalMs: null, departureMs: null,
    serverNowMs: Number.isFinite(sn) ? sn : null, activeMs: null, pauseLeftMs: PAUSE_CAP_MS, interruption: null, stopUsed: false, steps: [], practice: true,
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
 * Is a reason needed before the departure is stamped? The SERVER decides: over (live against server_now), guide switch on at arrival, and not a
 * later-day check-out. No minutes are calculated here. (WalkthroughForm uses overseerOverReason.reasonNeeded on the raw answer; this is the same
 * rule on the parsed visit.)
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
  // Writing it down never needs more than the 15-minute guide (Troy, 2026-12-17): any extra time goes to the walkthrough itself.
  if (last > GUIDE_120[4]) {
    firstFour[1] += last - GUIDE_120[4];
    return [...firstFour, GUIDE_120[4]];
  }
  return [...firstFour, last];
}

const MS_PER_MIN = 60000;

/**
 * ACTIVE minutes of a real visit at `nowMs` (server-corrected). The database's answer at server_now is the base; time since then is added only
 * while the visit is running:
 *   closed          -> the stored active time, fixed
 *   no interruption -> base + time since the read
 *   stop            -> base (a stop is taken out in full)
 *   pause           -> base, until the pause allowance left at the read is used up; after that it counts again
 */
export function activeMinutes(visit, nowMs) {
  if (!visit || visit.activeMs == null) return 0;
  if (visit.closed || visit.serverNowMs == null || !Number.isFinite(nowMs)) return visit.activeMs / MS_PER_MIN;
  const dt = Math.max(0, nowMs - visit.serverNowMs);
  const it = visit.interruption;
  if (!it) return (visit.activeMs + dt) / MS_PER_MIN;
  if (it.kind === "stop") return visit.activeMs / MS_PER_MIN;
  return (visit.activeMs + Math.max(0, dt - visit.pauseLeftMs)) / MS_PER_MIN;
}

/**
 * Practice only (nothing is stored, so pause and stop are simulated on the screen): active minutes from the practice walkthrough's own arrival
 * time. Same arithmetic as the database: a stop comes out in full, a pause up to 60 minutes in all.
 * @param {{arrivalMs:number, departureMs?:number|null, nowMs:number, pausedMs?:number, stoppedMs?:number, open?:{kind:'pause'|'stop', startedMs:number}|null}} p
 */
export function practiceActiveMinutes({ arrivalMs, departureMs = null, nowMs, pausedMs = 0, stoppedMs = 0, open = null }) {
  if (!Number.isFinite(arrivalMs)) return 0;
  const end = Number.isFinite(departureMs) ? departureMs : nowMs;
  if (!Number.isFinite(end)) return 0;
  const openMs = open && Number.isFinite(open.startedMs) ? Math.max(0, end - open.startedMs) : 0;
  const pause = pausedMs + (open?.kind === "pause" ? openMs : 0);
  const stop = stoppedMs + (open?.kind === "stop" ? openMs : 0);
  return Math.max(0, end - arrivalMs - stop - Math.min(pause, PAUSE_CAP_MS)) / MS_PER_MIN;
}

/** Whole-visit elapsed minutes (fractional), wall clock. Kept for the tests of the plain rule; the screen uses activeMinutes. */
export function elapsedMinutes({ arrivalMs, departureMs = null, nowMs }) {
  if (!Number.isFinite(arrivalMs)) return 0;
  const end = Number.isFinite(departureMs) ? departureMs : nowMs;
  if (!Number.isFinite(end)) return 0;
  return Math.max(0, (end - arrivalMs) / MS_PER_MIN);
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

// ---- pause and stop ---------------------------------------------------------------------------------------------------

export const INTERRUPT_KINDS = ["pause", "stop"];
export const INTERRUPT_LABELS = { pause: "Pause", stop: "Stop and finish tomorrow" };

/**
 * Evidence for a pause, a stop or a resume: a photo OR a typed "why no photo" (10 to 500 trimmed characters), never both, never neither.
 * Same rule as walkthrough_visit__evidence_ok. `skipReason` is only looked at when there is no photo.
 * @returns {string|null} the first problem as a sentence, or null when complete
 */
export function evidenceProblem({ photoPath = null, skipReason = "" } = {}) {
  if (photoPath) return null;
  const n = Array.from(String(skipReason ?? "").trim()).length;
  if (n === 0) return "Take a photo, or write why there is none.";
  if (n < MIN_SKIP_REASON_CHARS) return `Write at least ${MIN_SKIP_REASON_CHARS} characters about why there is no photo (you have ${n}).`;
  if (n > MAX_SKIP_REASON_CHARS) return `Keep it to ${MAX_SKIP_REASON_CHARS} characters or fewer (you have ${n}).`;
  return null;
}

/** What the database receives for the evidence: exactly one of the two. */
export function evidenceArgs({ photoPath = null, skipReason = "" } = {}) {
  return photoPath ? { photoPath, skipReason: null } : { photoPath: null, skipReason: String(skipReason ?? "").trim() };
}

/**
 * First thing missing before a pause or stop can be sent, or null. The reason rule is overseerOverReason.reasonProblem (code + 20 to 500 characters).
 * A stop is refused here when this walkthrough already used its one stop (the database refuses it too).
 */
export function interruptProblem({ kind, reason, evidence, stopUsed = false } = {}) {
  if (!INTERRUPT_KINDS.includes(kind)) return "Choose pause or stop.";
  if (kind === "stop" && stopUsed) return "This walkthrough has already been stopped once. It can be paused, not stopped again.";
  return reasonProblem(reason || {}) || evidenceProblem(evidence || {});
}

/** Pause time left as a label ("42 min left of your 60 minute pause"). */
export function pauseLeftLabel(pauseLeftMs) {
  const m = Math.max(0, Math.floor(Number(pauseLeftMs) / MS_PER_MIN));
  return `${m} min of your 60 minute pause left`;
}
