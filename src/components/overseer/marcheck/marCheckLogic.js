// Pure rules for the MAR check screen (no React, no network). The database decides everything that matters;
// these helpers only decide what the screen shows and which buttons wait.

/** Stored answers, in the order the three buttons appear. Labels are what the overseer reads. */
export const STATUS_ORDER = ["met", "needs_attention", "not_met"];
export const STATUS_LABELS = { met: "Yes", needs_attention: "Needs attention", not_met: "No" };
export const NOTE_MAX = 2000;
export const NOT_AVAILABLE = "Not available yet.";

export function statusLabel(s) { return STATUS_LABELS[s] || ""; }

/**
 * Days of supply (question 5). THE ONE NAMED PLACE for the limits on the screen; the database holds the same two numbers in
 * overseer__mc_days_limits(), and a test fails if they ever differ. 15 or more = Yes. 8 to 14 = Needs attention.
 * DAYS_URGENT_MAX or fewer = No AND urgent (leadership is alerted). Exactly 7 is urgent.
 */
export const DAYS_MET_AT = 15;
export const DAYS_URGENT_MAX = 7;
export const DAYS_MAX = 3650;
export const DAYS_ERROR = "Enter a whole number of days, 0 or more.";
export const ROW_MAX = 50;
export const MEDICATION_MAX = 100;
export const ROW_NOTE_MAX = 300;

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
  if (n > DAYS_URGENT_MAX) return { status: "needs_attention", urgent: false };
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

let rowCounter = 0;
/** A new empty row. The key is only for React; it is never sent. */
export function newRow(seed = {}) {
  rowCounter += 1;
  return { key: `row-${rowCounter}`, resident_id: "", medication_name: "", days: "", note: "", ...seed };
}

const isDaysItem = (item) => item?.answer_kind === "days";
const isFlagged = (status) => status === "needs_attention" || status === "not_met";

/** A row is complete when it names a resident and a medication (and, for the days question, a valid number). */
export function rowComplete(row, kind = "choice") {
  if (!row || !String(row.resident_id || "").trim() || !String(row.medication_name || "").trim()) return false;
  return kind === "days" ? parseDays(row.days) !== null : true;
}

/** answers = { [item_code]: { status, note, rows: [row] } } */
export function mergeAnswer(answers, code, patch) {
  return { ...answers, [code]: { ...(answers[code] || {}), ...patch } };
}

export function addRow(answers, code) {
  const rows = answers[code]?.rows || [];
  if (rows.length >= ROW_MAX) return answers;
  return mergeAnswer(answers, code, { rows: [...rows, newRow()] });
}
export function updateRow(answers, code, key, patch) {
  return mergeAnswer(answers, code, { rows: (answers[code]?.rows || []).map((r) => (r.key === key ? { ...r, ...patch } : r)) });
}
export function removeRow(answers, code, key) {
  return mergeAnswer(answers, code, { rows: (answers[code]?.rows || []).filter((r) => r.key !== key) });
}

export function answersFromServer(list) {
  const out = {};
  for (const a of list || []) {
    out[a.item_code] = {
      status: a.status, note: a.note || "",
      rows: (a.rows || []).map((r) => newRow({
        resident_id: r.resident_id, resident_name: r.resident_name || "", medication_name: r.medication_name || "",
        days: r.days === null || r.days === undefined ? "" : String(r.days), note: r.note || "",
      })),
    };
  }
  return out;
}

/** The answer question 5 will get from its rows: the LOWEST valid number sets it. No rows = Yes. */
export function daysAnswer(rows) {
  const nums = (rows || []).map((r) => parseDays(r.days)).filter((n) => n !== null);
  if (!nums.length) return { status: "met", urgent: false, lowest: null };
  const lowest = Math.min(...nums);
  return { ...statusFromDays(String(lowest)), lowest };
}

/** The status the screen treats as the answer for one question (a days question is always answered). */
export function effectiveStatus(item, a) {
  return isDaysItem(item) ? daysAnswer(a?.rows).status : a?.status;
}

/**
 * What a save sends. Only complete rows are sent (a half-typed row stays on the screen). A choice question that is Yes sends no rows
 * (the database removes them); a flagged one sends its list (it replaces what was saved); the days question always sends its list and
 * never a status (the database computes it).
 */
export function answersToArray(answers, items = null) {
  const kinds = {};
  for (const i of items || []) kinds[i.code] = i.answer_kind || "choice";
  const out = [];
  for (const [item_code, a] of Object.entries(answers || {})) {
    if (!a) continue;
    if (items && !(item_code in kinds)) continue;
    const note = a.note ? a.note : null;
    const rows = (a.rows || []).filter((r) => rowComplete(r, kinds[item_code] || "choice")).map((r) => {
      const row = { resident_id: r.resident_id, medication_name: String(r.medication_name).trim() };
      if (kinds[item_code] === "days") row.days = parseDays(r.days);
      if (r.note && String(r.note).trim()) row.note = String(r.note).trim();
      return row;
    });
    if (kinds[item_code] === "days") { out.push({ item_code, note, rows }); continue; }
    if (!a.status) continue;
    out.push(isFlagged(a.status) ? { item_code, status: a.status, note, rows } : { item_code, status: a.status, note });
  }
  return out;
}

/** Choice questions with no answer yet (the days question never counts: no rows means Yes). */
export function missingCodes(items, answers) {
  return (items || []).filter((i) => !isDaysItem(i) && !answers?.[i.code]?.status).map((i) => i.code);
}

/** Questions answered Needs attention or No that have no complete row yet. */
export function missingRowCodes(items, answers) {
  return (items || []).filter((i) => !isDaysItem(i) && isFlagged(answers?.[i.code]?.status)
    && !(answers[i.code].rows || []).some((r) => rowComplete(r, "choice"))).map((i) => i.code);
}

/** True when any row on the screen is started but not complete. */
export function hasIncompleteRow(items, answers) {
  return (items || []).some((i) => {
    const a = answers?.[i.code];
    if (!a || (!isDaysItem(i) && !isFlagged(a.status))) return false;
    return (a.rows || []).some((r) => !rowComplete(r, i.answer_kind || "choice"));
  });
}

export function canSubmit(items, answers) {
  return (items || []).length > 0 && missingCodes(items, answers).length === 0
    && missingRowCodes(items, answers).length === 0 && !hasIncompleteRow(items, answers);
}

/** answered = questions with an answer; flagged = how many tasks the complete rows will make. */
export function counts(items, answers) {
  const list = items || [];
  const answered = list.filter((i) => isDaysItem(i) || answers?.[i.code]?.status).length;
  let flagged = 0;
  for (const i of list) {
    const a = answers?.[i.code];
    if (isDaysItem(i)) flagged += (a?.rows || []).filter((r) => rowComplete(r, "days") && parseDays(r.days) < DAYS_MET_AT).length;
    else if (isFlagged(a?.status)) flagged += (a.rows || []).filter((r) => rowComplete(r, "choice")).length;
  }
  return { total: list.length, answered, flagged };
}

/** One plain sentence for the page, from a submit answer. */
export function submitSummary(r) {
  if (!r || r.ok !== true) return "";
  if (r.practice) {
    return r.tasks && r.tasks.length
      ? `Practice only. ${r.tasks.length} ${r.tasks.length === 1 ? "task" : "tasks"} would have been made. Nothing was created.`
      : "Practice only. Nothing was created.";
  }
  if (r.already_submitted) return "This MAR check was already submitted.";
  const n = Number(r.tasks_created || 0);
  if (n === 0) return "Submitted. Nothing needs fixing, so no tasks were added.";
  const due = r.tasks && r.tasks[0] && r.tasks[0].due_date ? ` Due ${formatDay(r.tasks[0].due_date)}.` : "";
  const urgent = Number(r.urgent_alerts || 0) > 0 ? " Leadership was alerted about the low supply." : "";
  return `Submitted. ${n} ${n === 1 ? "task was" : "tasks were"} added to your list.${due}${urgent}`;
}
