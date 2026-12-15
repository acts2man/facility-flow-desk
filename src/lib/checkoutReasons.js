// Plain reasons for a greyed-out check-out button (guided visit), the "answer something first" rule and the save time limit.
// Pure functions: GuidedVisit and useStampPanel only draw what these return. Wording that is also in the database
// (NO_ANSWERS_MESSAGE) is the same text on purpose: supabase/migrations/20261215041000_walkthrough_departure_needs_answers.sql.

export const NO_ANSWERS_MESSAGE = "Answer at least one item first.";
export const SAVE_BEFORE_STAMP_MS = 20000; // the save that runs before the departure stamp may take this long, then she is told
export const SAVE_TIMEOUT_MESSAGE = "Saving your answers is taking too long. Check your signal and press Try again.";
export const SAVE_FAILED_MESSAGE = "Your answers could not be saved yet. Check your signal and press Try again.";
export const SAVE_RETRY_OK_MESSAGE = "Your answers are saved. You can record your departure now.";

// How many items have an answer on this phone (met, needs attention, not met or N/A). reviewCounts() from walkthroughAnswers.js.
export function answeredCount(counts) {
  if (!counts) return 0;
  return (counts.met || 0) + (counts.needs_attention || 0) + (counts.not_met || 0) + (counts.na || 0);
}

// Why "Record departure" (or the arrival button) is grey right now, in one plain sentence; "" when it is not grey.
// Order: a save in progress, then whatever the screen itself is blocking on (no answers yet, the over-time reason, the visit check),
// then the photo. The screen's block is named first because the photo cannot help until it is cleared.
export function recordDisabledReason({ kind = "departure", recorded = false, busy = false, skipMode = false, hasPhoto = false, skipReasonOk = false, blockRecord = false, blockReason = "" }) {
  if (recorded) return "";
  if (busy) return "Saving. Please wait.";
  if (blockRecord) return blockReason || "Finish the step above first.";
  if (skipMode) { if (!skipReasonOk) return "Write at least 10 characters about why there is no photo."; }
  else if (!hasPhoto) return kind === "departure" ? "Take a departure photo first, or skip it and say why." : "Take an arrival photo first, or skip it and say why.";
  return "";
}

// Why "Finish visit" is grey right now; "" when it is not grey (a locked submit draws its own message).
export function finishDisabledReason({ busy = false, departureRecorded = false, noAnswers = false, blocker = null, gateLocked = false }) {
  if (busy) return "Sending. Please wait.";
  if (!departureRecorded) return "Finish waits for your departure. Record your departure photo first.";
  if (noAnswers) return NO_ANSWERS_MESSAGE;
  if (blocker) return `Fix this first: ${blocker.item?.label ? `${blocker.item.label}. ` : ""}${blocker.message || ""}`.trim();
  if (gateLocked) return "";
  return "";
}

// Race a promise against a time limit: { timedOut: true } or { timedOut: false, value }. The promise itself is not cancelled.
export function raceTimeout(promise, ms) {
  let t;
  const limit = new Promise((resolve) => { t = setTimeout(() => resolve({ timedOut: true }), ms); });
  return Promise.race([Promise.resolve(promise).then((value) => ({ timedOut: false, value })), limit]).finally(() => clearTimeout(t));
}

// Leadership's line for answers entered after the overseer's check-out (walkthrough_get -> entered_after_checkout). "" when there are none.
export function lateEntryLine(late) {
  const n = Number(late?.count);
  if (!Number.isFinite(n) || n < 1) return "";
  const when = (iso) => { try { return new Date(iso).toLocaleString("en-US", { timeZone: "America/Los_Angeles", dateStyle: "medium", timeStyle: "short" }); } catch { return ""; } };
  const first = late.first_at ? when(late.first_at) : "";
  return `${n === 1 ? "1 answer was" : `${n} answers were`} entered after check-out${first ? `, the first on ${first} (Pacific)` : ""}. The arrival and departure times are as recorded at the visit.`;
}
