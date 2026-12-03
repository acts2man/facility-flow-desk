// Pure rules for the MAR check screen (no React, no network). The database decides everything that matters;
// these helpers only decide what the screen shows and which buttons wait.

/** Stored answers, in the order the three buttons appear. Labels are what the overseer reads. */
export const STATUS_ORDER = ["met", "needs_attention", "not_met"];
export const STATUS_LABELS = { met: "Yes", needs_attention: "Needs attention", not_met: "No" };
export const NOTE_MAX = 2000;
export const NOT_AVAILABLE = "Not available yet.";

export function statusLabel(s) { return STATUS_LABELS[s] || ""; }

/** Question 5 is a number. The database decides the answer from it; these mirror its rules only to show the result while typing. */
export const DAYS_MET_AT = 15;      // 15 or more days: Yes
export const DAYS_ATTENTION_AT = 7; // 7 to 14 days: Needs attention; under 7: No and urgent
export const DAYS_MAX = 3650;
export const DAYS_ERROR = "Enter a whole number of days, 0 or more.";

/** A whole number from 0 to 3650 from what was typed, else null (blank, letters, decimals, negatives, too big). */
export function parseDays(raw) {
  const t = String(raw ?? "").trim();
  if (!/^[0-9]{1,4}$/.test(t)) return null;
  const n = Number(t);
  return n > DAYS_MAX ? null : n;
}

/** { status, urgent } for a typed number, or null when it is not a valid number. */
export function statusFromDays(raw) {
  const n = parseDays(raw);
  if (n === null) return null;
  if (n >= DAYS_MET_AT) return { status: "met", urgent: false };
  if (n >= DAYS_ATTENTION_AT) return { status: "needs_attention", urgent: false };
  return { status: "not_met", urgent: true };
}

/** The questions are stored in the owner's own words ("nothing is expired"); the screen only capitalises the first letter. */
export function capitalizeFirst(text) {
  const t = String(text || "");
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : "";
}

/** The Monday on or before a 'YYYY-MM-DD' date (calendar math only, no time zones). */
export function mondayOf(isoDate) {
  const [y, m, d] = String(isoDate).split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - ((dt.getUTCDay() + 6) % 7)); // Monday = 0
  const pad = (n) => String(n).padStart(2, "0");
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

export function formatDay(isoDate) {
  if (!isoDate) return "";
  const [y, m, d] = String(isoDate).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
}

export function newClientKey() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/** answers = { [item_code]: { status, note } } */
export function mergeAnswer(answers, code, patch) {
  return { ...answers, [code]: { ...(answers[code] || {}), ...patch } };
}

export function answersFromServer(list) {
  const out = {};
  for (const a of list || []) {
    out[a.item_code] = { status: a.status, note: a.note || "" };
    if (a.days !== undefined && a.days !== null) out[a.item_code].days = String(a.days);
  }
  return out;
}

/**
 * Only entries that have a status can be saved (the database refuses an answer without one). A number question sends the number
 * (never a status: the database computes it) and is left out until the number is valid.
 */
export function answersToArray(answers, codes = null) {
  return Object.entries(answers || {})
    .filter(([code, a]) => a && a.status && (!codes || codes.has(code)) && (a.days === undefined || parseDays(a.days) !== null))
    .map(([item_code, a]) => (a.days !== undefined
      ? { item_code, days: parseDays(a.days), note: a.note ? a.note : null }
      : { item_code, status: a.status, note: a.note ? a.note : null }));
}

export function missingCodes(items, answers) {
  return (items || []).filter((i) => !answers?.[i.code]?.status).map((i) => i.code);
}

export function canSubmit(items, answers) {
  return (items || []).length > 0 && missingCodes(items, answers).length === 0;
}

export function counts(items, answers) {
  const list = items || [];
  const answered = list.filter((i) => answers?.[i.code]?.status).length;
  const flagged = list.filter((i) => ["needs_attention", "not_met"].includes(answers?.[i.code]?.status)).length;
  return { total: list.length, answered, flagged };
}

/** One plain sentence for the page, from a submit answer. */
export function submitSummary(r) {
  if (!r || r.ok !== true) return "";
  if (r.practice) {
    return r.tasks && r.tasks.length
      ? `Practice only. ${r.tasks.length} ${r.tasks.length === 1 ? "answer" : "answers"} would have made a task. Nothing was created.`
      : "Practice only. Nothing was created.";
  }
  if (r.already_submitted) return "This MAR check was already submitted.";
  const n = Number(r.tasks_created || 0);
  if (n === 0) return "Submitted. Nothing needs fixing, so no tasks were added.";
  const due = r.tasks && r.tasks[0] && r.tasks[0].due_date ? ` Due ${formatDay(r.tasks[0].due_date)}.` : "";
  const urgent = Number(r.urgent_alerts || 0) > 0 ? " Leadership was alerted about the low supply." : "";
  return `Submitted. ${n} ${n === 1 ? "task was" : "tasks were"} added to your list.${due}${urgent}`;
}
