// Over-time reason rules for the overseer check-out (walkthrough departure step). Pure functions, no network.
//
// WHAT THE DATABASE DECIDES (walkthrough_visit, migrations 20261203183000 and 20261207043500): whether a visit is over its time
// (visit_get returns `over`, `enforce`, `no_checkout`), whether a check-out is refused ("...You are over your allowed time."), and
// whether a reason is acceptable: walkthrough_visit__reason_problem = a code from the list below AND an explanation of 20 to 500
// trimmed characters that is not junk (fewer than 4 distinct characters once spaces are left out, case ignored). visit_set_over_reason
// and the check-out trigger both use it, and the same rule guards a pause or stop (visit_interrupt).
// This file mirrors that rule so the screen can say what is missing before it asks; the database stays the authority (it answers
// reason_too_short / reason_junk and the screen shows its sentence). The same rule is used for a pause or a stop (see visitLogic.js).

export const OVER_REASON_CODES = ["licensing_visit", "resident_emergency_awol", "staff_shortage", "other"];

export const OVER_REASON_LABELS = {
  licensing_visit: "Licensing visit",
  resident_emergency_awol: "Resident emergency or AWOL",
  staff_shortage: "Caregiver shortage",
  other: "Other",
};

export const OVER_REASON_PROMPTS = {
  licensing_visit: "What occurred during the visit?",
  resident_emergency_awol: "Explain the emergency",
  staff_shortage: "Which shifts and what did you do about it?",
  other: "Describe what happened",
};

export const OVER_REASON_MIN = 20;
export const OVER_REASON_MAX = 500;

export const OVER_REASON_TITLE = "You are over your allowed time";
export const OVER_REASON_HELP = "Choose a reason and explain it before you record your departure.";

/** The database's refusal text contains this phrase (visit_reason_required / visit_reason_text_required). */
const REFUSAL = /over your allowed time/i;
export const isOverTimeRefusal = (message) => REFUSAL.test(String(message || ""));

/**
 * visit_set_over_reason answers { ok:false, code:'already_checked_out' } once the departure is stamped. When the phone never got
 * the reply to the stamp, her next tap meets that answer; it means "the earlier tap worked", so the form goes on to the stamp
 * (which is idempotent and returns the stored time). Matched on the code only, never on words, and no other answer counts.
 */
export const isAlreadyCheckedOut = (r) => !!r && r.ok === false && r.code === "already_checked_out";

/** How long Record departure waits for the first visit_get before it lets her go on (the database still refuses an over-time check-out). */
export const VISIT_CHECK_TIMEOUT_MS = 8000;

/** Junk, as the database counts it: fewer than 4 distinct characters once whitespace (U+00A0 included) is left out, case ignored. */
export function isJunkReason(text) {
  const distinct = new Set(Array.from(trimReason(text).toLowerCase()).filter((c) => !/[\s\u00a0]/.test(c)));
  return distinct.size < 4;
}
export const trimReason = (text) => String(text ?? "").trim();
/** Length in characters as the database counts them (code points, not UTF-16 units). */
export const reasonLength = (text) => Array.from(trimReason(text)).length;

/**
 * Does this check-out need a reason? Mirrors the trigger: switch on at arrival (`enforce`), over time, and not a
 * next-day check-out (`no_checkout` = the Pacific day has already changed, which the database stores as
 * forgot_to_check_out and never asks a reason for). A practice walkthrough never needs one.
 * `visitResponse` is visit_get's answer; anything that is not a clean { ok, visit } answer needs nothing on screen
 * (the database is still the authority and the refusal path below shows the panel if it disagrees).
 */
export function reasonNeeded(visitResponse, { isPractice = false } = {}) {
  if (isPractice) return false;
  const v = visitResponse?.ok && !visitResponse.practice ? visitResponse.visit : null;
  if (!v || v.closed) return false;
  return !!v.enforce && !!v.over && !v.no_checkout;
}

/** The first thing wrong with a { code, text } pick, as a sentence for the screen, or null when it is complete. */
export function reasonProblem({ code, text } = {}) {
  if (!OVER_REASON_CODES.includes(code)) return "Choose a reason.";
  const n = reasonLength(text);
  if (n === 0) return "Type an explanation.";
  if (n < OVER_REASON_MIN) return `Add a little more: at least ${OVER_REASON_MIN} characters (you have ${n}).`;
  if (n > OVER_REASON_MAX) return `Keep it to ${OVER_REASON_MAX} characters or fewer (you have ${n}).`;
  if (isJunkReason(text)) return "Write a real explanation in your own words, not repeated characters.";
  return null;
}
export const reasonComplete = (pick) => reasonProblem(pick) === null;

/** Start value for the panel; picks up a reason already stored on the visit (an earlier attempt that did not finish). */
export function initialReason(visitResponse) {
  const v = visitResponse?.ok && !visitResponse.practice ? visitResponse.visit : null;
  const code = v && OVER_REASON_CODES.includes(v.reason_code) ? v.reason_code : "";
  return { code, text: code ? String(v.reason_text ?? "") : "" };
}
