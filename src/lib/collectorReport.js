// Collector Report and "close an item" rules shared by the worklist, the end-of-day
// review and the Collector Report page. The database is the authority:
//   collections_skip_reasons()        -> COLLECTIONS_SKIP_REASONS (drift test)
//   collection_effort_is_resend()     -> isResendEffort() in collectionsReview.js
//   collection_effort_is_attempt()    -> isAttemptEffort() below
// MasterCare never counts for or against the collector.

/** Reasons a collector may close a queue item when nothing was needed today. */
export const COLLECTIONS_SKIP_REASONS = [
  { value: "skip_paid", label: "Already paid" },
  { value: "skip_plan", label: "On a payment plan or promise" },
  { value: "skip_hold", label: "Disputed, on hold, or being corrected" },
  { value: "skip_other_person", label: "Someone else is handling it" },
  { value: "skip_other", label: "Other (say why)" },
];

/** How a closed item was closed, in plain words (closed_reason). */
export const CLOSED_REASON_LABELS = {
  worked: "Worked (attempt logged)",
  effort: "Closed when an attempt was logged",
  batch: "Batch item",
  system: "Closed by the system",
  no_attempt: "Closed with no attempt (before this change)",
  ...Object.fromEntries(COLLECTIONS_SKIP_REASONS.map((r) => [r.value, r.label])),
};

export const SKIP_OTHER_MIN_NOTE = 5;

/** Is this reason/note pair acceptable to collections_worklist_close()? */
export function validateSkip(reason, note) {
  if (!COLLECTIONS_SKIP_REASONS.some((r) => r.value === reason)) return "Pick a reason.";
  if (reason === "skip_other" && String(note || "").trim().length < SKIP_OTHER_MIN_NOTE) {
    return "Say in a few words why nothing was needed.";
  }
  return null;
}

/** Mirror of collection_effort_is_resend(). */
export function isResend(effort) {
  if (!effort) return false;
  if (effort.outcome === "reminder_resent") return true;
  return String(effort.notes || "").trim().toLowerCase().startsWith("invoice reminder resent");
}

/** Mirror of collection_effort_is_attempt(): a person-made attempt. */
export function isAttemptEffort(effort) {
  if (!effort) return false;
  if (isResend(effort)) return false;
  if (effort.outcome === "statement_sent") return false;
  // A Billing - Collections note copied into the history (2026-12-16) is not work.
  if (effort.outcome === "note") return false;
  if (effort.contact_method === "system") return false;
  return true;
}

export const OUTCOME_LABELS = {
  no_answer: "No answer",
  left_voicemail: "Left voicemail",
  spoke_to_rp: "Spoke with them",
  payment_promised: "Promise to pay",
  payment_received: "Payment received",
  refused: "Refused",
  bad_contact: "Bad contact info",
  disputed: "Disputed",
  escalated: "Escalated",
  statement_sent: "Statement sent",
  reminder_resent: "Invoice resent",
  note: "Collections note",
  other: "Other",
};

export const METHOD_LABELS = {
  phone: "Call",
  email: "Email",
  text: "Text",
  mail: "Mail",
  in_person: "In person",
  other: "Other",
  system: "System",
};

export function money(n) {
  const v = Number(n || 0);
  return v.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
}

export function pct(part, whole) {
  const w = Number(whole || 0);
  if (w <= 0) return null;
  return Math.round((100 * Number(part || 0)) / w);
}

/** Monday..Friday of the week holding `isoDate` (YYYY-MM-DD), as YYYY-MM-DD strings. */
export function weekRange(isoDate) {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dow = (dt.getUTCDay() + 6) % 7; // Monday = 0
  const mon = new Date(dt);
  mon.setUTCDate(dt.getUTCDate() - dow);
  const fri = new Date(mon);
  fri.setUTCDate(mon.getUTCDate() + 4);
  const f = (x) => x.toISOString().slice(0, 10);
  return { start: f(mon), end: f(fri) };
}

/** Shift a YYYY-MM-DD date by n days. */
export function addDays(isoDate, n) {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}

/** "1 call" / "3 calls". */
export function plural(n, one, many) {
  const k = Number(n) || 0;
  return `${k} ${k === 1 ? one : many || `${one}s`}`;
}

/**
 * The short neutral "My day" line shown above the worklist, built from
 * get_collector_day. Counts only, no grade.
 */
export function myDayLine(day) {
  if (!day) return "";
  const a = day.attempts || {};
  const w = day.work || {};
  const parts = [plural(a.total, "attempt")];
  if (a.total > 0) parts[0] += ` on ${plural(a.accounts, "account")}`;
  if (a.promises > 0) parts.push(plural(a.promises, "promise"));
  if (w.payments_posted > 0) parts.push(`${plural(w.payments_posted, "payment")} posted`);
  if (w.tasks_closed > 0) parts.push(`${plural(w.tasks_closed, "task")} done`);
  return parts.join(" · ");
}

/** Has the day's queue been cleared (nothing open)? */
export function queueCleared(day) {
  return !!day && (day.queue?.due || 0) > 0 && (day.queue?.open || 0) === 0;
}
