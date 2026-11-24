// New-inbound-email alert: the rules, with no React and no browser in them.
//
// WHY A SEPARATE FILE. Everything here is a decision — "does this message
// deserve an alert", "is this a burst", "what should the tab say", "is sound
// muted for this person". The React provider
// (src/components/communications/NewEmailNotificationsProvider.jsx) only wires
// these to a Realtime channel, a toast and the document title. The repo's test
// environment is `environment: "node"` (vitest.config.js), so pure rules are
// the part that can actually be tested — and the access rule is the part that
// MUST be.
//
// THE ACCESS RULE IS NOT REIMPLEMENTED HERE. "A thread the user can see on the
// Emails page" is TWO existing gates, and `shouldAlert` asks both:
//
//   1. canAccess(..., "/communications", ...) from src/lib/permissions.js — the
//      SAME call Layout.jsx makes to decide whether to render the page or
//      "Access Denied" (Layout passes the effective role, the effective user's
//      platform role, additionalRoles and tabAccess; so does this).
//   2. filterThreadsByAccess() from src/lib/threadAccess.js — the SAME function
//      the Emails page applies to every thread it renders (Communications.jsx
//      calls it on `allThreadsRaw` and again on the Sent pool). A one-thread
//      array is exactly "would the page show me this thread".
//
// BOTH are needed, and gate 1 is not decoration. `home_director` holds the
// workforce/LLC inbox grant in threadAccess (WORKFORCE_INBOX_ROLES) but
// canAccess REFUSES it "/communications" unless it also carries a
// Communications tab grant — measured 2026-11-24. On thread access alone a home
// director with no tab grant would have been toasted for every LLC timesheet
// email (1,487 of them in the 60 days to 2026-11-24) and every toast would have
// opened "Access Denied". Caregivers, care_home_staff, home_admin and
// care_home_admin are refused the route the same way.
//
// Do not add a third, local set of inbox rules here: if either gate changes,
// this follows.

import { filterThreadsByAccess } from "@/lib/threadAccess";
import { canAccess } from "@/lib/permissions";

/** The Emails page's own route. canAccess takes the bare path, not the ?tab= nav href. */
export const COMMUNICATIONS_PATH = "/communications";

/** communication_message.direction value for mail that came IN to the CRM. */
export const INBOUND_DIRECTION = "inbound";

/** Burst window, and how many individual toasts are allowed inside it. */
export const BURST_WINDOW_MS = 5000;
export const BURST_THRESHOLD = 3; // "more than 3 in 5 seconds" collapses

/**
 * Whether this seat can open the Emails page at all — Layout.jsx's own route
 * gate, called with the same arguments it uses. A seat that would be shown
 * "Access Denied" must never be alerted about a thread, however the inbox
 * grants fall out.
 */
export function canOpenEmailsPage({ user, functionalRole, additionalRoles, tabAccess } = {}) {
  try {
    return !!canAccess(
      functionalRole,
      user?.role,
      COMMUNICATIONS_PATH,
      Array.isArray(additionalRoles) ? additionalRoles : [],
      Array.isArray(tabAccess) ? tabAccess : [],
    );
  } catch {
    return false; // fail closed
  }
}

/**
 * Whether the Emails page would show this thread to this user.
 *
 * `user` / `functionalRole` must be the EFFECTIVE pair from useAuth (the same
 * two values Communications.jsx passes), so "view as" shows the alerts of the
 * person being viewed, exactly as the inbox does.
 */
export function canSeeThread(thread, user, functionalRole) {
  if (!thread || !thread.id) return false;
  try {
    return filterThreadsByAccess([thread], user, functionalRole).length === 1;
  } catch {
    // A malformed thread row must never alert — and never throw into a
    // Realtime callback. Fail closed.
    return false;
  }
}

/**
 * The whole alert test, as one decision with a reason attached (the reason is
 * what the tests assert on, and what makes a "why did/didn't I get a toast"
 * question answerable).
 *
 * Alerts only when ALL of these hold:
 *   • the message is inbound,
 *   • its thread is neither junk nor deleted,
 *   • the user can open the Emails page,
 *   • the Emails page would show that thread to this user, and
 *   • the user is not already looking at that thread.
 */
export function shouldAlert({
  message, thread, user, functionalRole, additionalRoles, tabAccess, activeThreadId,
} = {}) {
  if (!message) return { alert: false, reason: "no-message" };
  if (message.direction !== INBOUND_DIRECTION) return { alert: false, reason: "not-inbound" };
  if (!user) return { alert: false, reason: "no-user" };
  if (!thread) return { alert: false, reason: "no-thread" };
  if (thread.is_junk === true) return { alert: false, reason: "junk" };
  if (thread.is_deleted === true) return { alert: false, reason: "deleted" };
  if (!canOpenEmailsPage({ user, functionalRole, additionalRoles, tabAccess })) {
    return { alert: false, reason: "no-page-access" };
  }
  if (!canSeeThread(thread, user, functionalRole)) return { alert: false, reason: "no-access" };
  // String-compare: communication_message.thread_id is text while
  // communication_thread.id is uuid, so never compare them with ===
  // across types without normalising.
  if (activeThreadId && String(activeThreadId) === String(message.thread_id)) {
    return { alert: false, reason: "thread-open" };
  }
  return { alert: true, reason: "ok" };
}

/** Who it is from, for the toast title. Never an empty string. */
export function senderLabel(message) {
  const name = typeof message?.from_name === "string" ? message.from_name.trim() : "";
  if (name) return name;
  const email = typeof message?.from_email === "string" ? message.from_email.trim() : "";
  if (email) return email;
  return "Unknown sender";
}

/** What it is about. Falls back to the thread's subject, then a placeholder. */
export function subjectLabel(message, thread) {
  const own = typeof message?.subject === "string" ? message.subject.trim() : "";
  if (own) return own;
  const threadSubject = typeof thread?.subject === "string" ? thread.subject.trim() : "";
  if (threadSubject) return threadSubject;
  return "(no subject)";
}

/**
 * Toast text for ONE message. The channel only changes the noun: inbound rows
 * are email today (measured on live), but an inbound SMS must not be announced
 * as an email. It is NOT a filter — the rules above decide what alerts.
 */
export function singleToastContent(message, thread) {
  const isEmail = !message?.channel || message.channel === "email";
  return {
    title: `${isEmail ? "New email" : "New message"} from ${senderLabel(message)}`,
    description: subjectLabel(message, thread),
  };
}

/** Toast text for a collapsed burst. */
export function batchToastContent(count) {
  const n = Math.max(2, Number(count) || 2);
  return { title: `${n} new emails`, description: "Open the Emails page to read them." };
}

// ── Burst collapsing ────────────────────────────────────────────────────────
// A rolling BURST_WINDOW_MS window. The first BURST_THRESHOLD messages in a
// window each get their own toast, so ordinary traffic is immediate. The moment
// a 4th lands inside the same window the individual toasts stop and ONE toast
// carries the running count instead — which is why `batch` returns the count and
// `firstOfBatch`: the provider opens a toast on the first batch event and
// updates that same toast afterwards rather than stacking more.
//
// Live volume justifies this: 4,336 inbound messages in the 30 days to
// 2026-11-24, which arrive in clumps (a Resend delivery sweep), not evenly.

export function createBurstState() {
  return { windowStart: 0, inWindow: 0 };
}

/**
 * Fold one qualifying message into the burst state.
 * @returns {{ state: object, action: { kind: "single" }|{ kind: "batch", count: number, firstOfBatch: boolean } }}
 */
export function pushBurstEvent(state, nowMs) {
  const prev = state || createBurstState();
  const now = Number(nowMs) || 0;
  const fresh = !prev.windowStart || now - prev.windowStart > BURST_WINDOW_MS;
  const inWindow = fresh ? 1 : prev.inWindow + 1;
  const next = { windowStart: fresh ? now : prev.windowStart, inWindow };
  if (inWindow <= BURST_THRESHOLD) return { state: next, action: { kind: "single" } };
  return {
    state: next,
    action: { kind: "batch", count: inWindow, firstOfBatch: inWindow === BURST_THRESHOLD + 1 },
  };
}

// ── Tab title ───────────────────────────────────────────────────────────────

/**
 * The document title while the tab is hidden and `count` messages have arrived
 * unseen. `count` of 0 (or a focused tab) restores `baseTitle` — the caller
 * passes the title it captured before it started counting, so nothing is lost.
 */
export function tabTitleFor(count, baseTitle) {
  const n = Number(count) || 0;
  const base = baseTitle || "";
  if (n <= 0) return base;
  return `(${n}) New email${n === 1 ? "" : "s"}`;
}

// ── Per-person sound preference ─────────────────────────────────────────────
// Browser storage only, like src/lib/composeWindowSize.js: a per-viewer
// convenience, every access guarded because storage can be blocked or throw
// (private window, site data off). Keyed on the REAL signed-in login, not the
// "view as" identity — muting is a choice made by the human at the keyboard.

const MUTE_KEY_PREFIX = "comms-new-email-muted:";
const POPUP_KEY_PREFIX = "comms-new-email-popups:";

function keyFor(prefix, userId) {
  return `${prefix}${userId || "anonymous"}`;
}

export function readSoundMuted(userId, storage = globalThis.localStorage) {
  try {
    return storage?.getItem(keyFor(MUTE_KEY_PREFIX, userId)) === "1";
  } catch {
    return false; // storage unavailable: default to audible
  }
}

export function writeSoundMuted(userId, muted, storage = globalThis.localStorage) {
  try {
    if (muted) storage?.setItem(keyFor(MUTE_KEY_PREFIX, userId), "1");
    else storage?.removeItem(keyFor(MUTE_KEY_PREFIX, userId));
  } catch {
    /* storage unavailable: the choice just won't be remembered */
  }
}

/**
 * Whether this person asked for desktop popups. Remembering the ASK is separate
 * from the browser's own permission: popups are used only when this is true AND
 * Notification.permission === "granted".
 */
export function readDesktopPopups(userId, storage = globalThis.localStorage) {
  try {
    return storage?.getItem(keyFor(POPUP_KEY_PREFIX, userId)) === "1";
  } catch {
    return false;
  }
}

export function writeDesktopPopups(userId, enabled, storage = globalThis.localStorage) {
  try {
    if (enabled) storage?.setItem(keyFor(POPUP_KEY_PREFIX, userId), "1");
    else storage?.removeItem(keyFor(POPUP_KEY_PREFIX, userId));
  } catch {
    /* storage unavailable */
  }
}
