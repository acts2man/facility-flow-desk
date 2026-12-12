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
/** 15 to 21 days of supply is a notice, not a problem ("will run low before next week's check"). 22 or more shows nothing. The database holds the same 21. */
export const NOTICE_MAX = 21;
export const NOTICE_TEXT = "Will run low before next week's check.";
export const DAYS_ERROR = "Enter a whole number of days, 0 or more.";
export const ISSUE_MAX = 40;
export const MEDICATION_MAX = 100;
export const ROW_NOTE_MAX = 300;
export const DAYS_CODE = "MAR5";

/** The note put on a medication row when a ticked "Order it now" notice row is moved under the problems, so the tick is not lost silently. */
export const ORDER_TICK_NOTE = "Order it now was ticked.";

/** "1 day", "0 days", "14 days". The screen never says "1 days". */
export function daysWord(n) {
  return `${n} ${Number(n) === 1 ? "day" : "days"}`;
}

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
/** A new empty notice row (a medication with 15 to 21 days left). Not a problem: it makes no task unless Order it now is on. */
export function newNotice(seed = {}) {
  rowCounter += 1;
  return { key: `notice-${rowCounter}`, medication_name: "", days: "", order_now: false, ...seed };
}
export function noticeComplete(n) {
  if (!n || !String(n.medication_name || "").trim()) return false;
  const d = parseDays(n.days);
  return d !== null && d >= DAYS_MET_AT && d <= NOTICE_MAX;
}
/** What the screen says about a typed notice row, or "" when it is fine or blank. */
export function noticeProblem(n) {
  const raw = String(n?.days ?? "").trim();
  if (raw === "") return "";
  const d = parseDays(n.days);
  if (d === null) return DAYS_ERROR;
  if (d < DAYS_MET_AT) return `${daysWord(d)} is a problem, not a notice. Tap Move to problems.`;
  if (d > NOTICE_MAX) return `A notice is for ${DAYS_MET_AT} to ${NOTICE_MAX} days of supply. ${NOTICE_MAX + 1} or more days needs nothing.`;
  return "";
}
/**
 * True when a notice row carries a whole number of days below 15: it is a problem, not a notice, and belongs under the
 * problems. A blank, a non-number and 22 or more are NOT this (they are fixed or removed on the row itself).
 */
export function noticeIsProblem(n) {
  const d = parseDays(n?.days);
  return d !== null && d < DAYS_MET_AT;
}

/** A new empty medication row (days of supply). The key is only for React; it is never sent. */
export function newMed(seed = {}) {
  rowCounter += 1;
  return { key: `med-${rowCounter}`, medication_name: "", days: "", note: "", ...seed };
}

const isFlagged = (status) => status === "needs_attention" || status === "not_met";

/** A medication row is complete when it has a name and a whole number of days that is a problem (14 or fewer). */
export function medComplete(m) {
  if (!m || !String(m.medication_name || "").trim()) return false;
  const n = parseDays(m.days);
  return n !== null && n < DAYS_MET_AT;
}
/** What the screen says about a typed medication row, or "" when it is fine. */
export function medProblem(m) {
  const raw = String(m?.days ?? "").trim();
  if (raw === "") return "";
  const n = parseDays(m.days);
  if (n === null) return DAYS_ERROR;
  if (n >= DAYS_MET_AT) return `${DAYS_MET_AT} or more days of supply is fine and is not a problem. Remove this row.`;
  return "";
}

/** The server's roster -> screen state. Ticks are the choice problems; meds are the days-of-supply problems. */
export function residentsFromServer(list) {
  return (list || []).map((r) => {
    const ticks = {}; const meds = [];
    for (const i of r.issues || []) {
      if (i.item_code === DAYS_CODE) meds.push(newMed({ medication_name: i.medication_name || "", days: i.days === null || i.days === undefined ? "" : String(i.days), note: i.note || "" }));
      else ticks[i.item_code] = true;
    }
    const notices = (r.notices || []).map((n) => newNotice({ medication_name: n.medication_name || "", days: n.days === null || n.days === undefined ? "" : String(n.days), order_now: !!n.order_now }));
    return { resident_id: r.resident_id, resident_name: r.resident_name || "", status: r.status || null, note: r.note || "", left: !!r.left,
      on_hold: !!r.on_hold, na_codes: r.na_codes || [], ticks, meds, notices };
  });
}

const patchResident = (residents, id, fn) => residents.map((r) => (r.resident_id === id ? fn(r) : r));
export function setStatus(residents, id, status) {
  return patchResident(residents, id, (r) => (status === "met" ? { ...r, status, ticks: {}, meds: [] } : { ...r, status }));
}
export function setNote(residents, id, note) { return patchResident(residents, id, (r) => ({ ...r, note })); }
export function toggleTick(residents, id, code) {
  return patchResident(residents, id, (r) => ((r.na_codes || []).includes(code) ? r : { ...r, ticks: { ...r.ticks, [code]: !r.ticks[code] } }));
}
export function addMed(residents, id) {
  return patchResident(residents, id, (r) => (r.meds.length >= ISSUE_MAX ? r : { ...r, meds: [...r.meds, newMed()] }));
}
export function updateMed(residents, id, key, patch) {
  return patchResident(residents, id, (r) => ({ ...r, meds: r.meds.map((m) => (m.key === key ? { ...m, ...patch } : m)) }));
}
export function addNotice(residents, id) {
  return patchResident(residents, id, (r) => ((r.notices || []).length >= ISSUE_MAX ? r : { ...r, notices: [...(r.notices || []), newNotice()] }));
}
export function updateNotice(residents, id, key, patch) {
  return patchResident(residents, id, (r) => ({ ...r, notices: (r.notices || []).map((n) => (n.key === key ? { ...n, ...patch } : n)) }));
}
export function removeNotice(residents, id, key) {
  return patchResident(residents, id, (r) => ({ ...r, notices: (r.notices || []).filter((n) => n.key !== key) }));
}
export function removeMed(residents, id, key) {
  return patchResident(residents, id, (r) => ({ ...r, meds: r.meds.filter((m) => m.key !== key) }));
}

/**
 * True when the "Move to problems" button is offered on this notice row: the row is a problem (below 15 days) and the
 * resident is not already carrying the most medication rows a resident may have. THE ONE PLACE that rule lives.
 */
export function canMoveNotice(r, n) {
  return noticeIsProblem(n) && (r?.meds || []).length < ISSUE_MAX;
}

/**
 * Move one notice row under the problems. One tap: the resident becomes Needs attention unless she is already flagged
 * (a No stays a No), a medication row is created with the SAME medication name and the SAME days, and the notice row
 * goes. Nothing is saved and nothing is submitted; nothing already typed is touched (her note, her ticks, her other
 * rows and her other residents all stay as they are). A ticked "Order it now" is carried into the new row's note,
 * which she can read and edit, because a problem row has no tick of its own.
 * Refuses (returns the residents unchanged) when the row is not a problem row or she is at the medication-row limit.
 */
export function moveNoticeToProblem(residents, id, key) {
  return patchResident(residents, id, (r) => {
    const n = (r.notices || []).find((x) => x.key === key);
    if (!n || !canMoveNotice(r, n)) return r;
    const med = newMed({ medication_name: n.medication_name, days: n.days, note: n.order_now ? ORDER_TICK_NOTE : "" });
    return {
      ...r,
      status: isFlagged(r.status) ? r.status : "needs_attention",
      meds: [...(r.meds || []), med],
      notices: (r.notices || []).filter((x) => x.key !== key),
    };
  });
}

/** How many problems one resident carries on the screen (ticks plus complete medication rows). */
export function problemCount(r) {
  return Object.entries(r.ticks || {}).filter(([code, on]) => on && !(r.na_codes || []).includes(code)).length + (r.meds || []).filter(medComplete).length;
}
/** The answer the database will store: the worst result. A days-of-supply row of 7 or fewer forces No. */
export function resultStatus(r) {
  if (!r?.status) return null;
  if (r.status !== "met" && (r.meds || []).some((m) => medComplete(m) && parseDays(m.days) <= DAYS_URGENT_MAX)) return "not_met";
  return r.status;
}

/** What a save sends. Residents with no answer yet are not sent. A Yes sends no problems; a flagged resident sends the full list. */
export function residentsToArray(residents, items = null) {
  const known = new Set((items || []).map((i) => i.code));
  const out = [];
  for (const r of residents || []) {
    if (r.left) continue;
    // a resident on hospital hold who was never tapped counts as Yes. She is sent only when she carries a notice, so the notice is not lost.
    const heldDefault = !r.status && r.on_hold && (r.notices || []).some(noticeComplete);
    if (!r.status && !heldDefault) continue;
    const status = r.status || "met";
    const entry = { resident_id: r.resident_id, status, note: r.note ? r.note : null };
    if (isFlagged(status)) {
      const issues = [];
      for (const [code, on] of Object.entries(r.ticks || {})) if (on && (!items || known.has(code)) && !(r.na_codes || []).includes(code)) issues.push({ item_code: code });
      for (const m of r.meds || []) {
        if (!medComplete(m)) continue;
        const row = { item_code: DAYS_CODE, medication_name: String(m.medication_name).trim(), days: parseDays(m.days) };
        if (m.note && String(m.note).trim()) row.note = String(m.note).trim();
        issues.push(row);
      }
      entry.issues = issues;
    }
    // the list always goes with an answer, so removing the last notice clears it; a notice is not a problem and is never counted as one
    entry.notices = (r.notices || []).filter(noticeComplete).map((n) => ({ medication_name: String(n.medication_name).trim(), days: parseDays(n.days), order_now: !!n.order_now }));
    out.push(entry);
  }
  return out;
}

const active = (residents) => (residents || []).filter((r) => !r.left);
/** The names of the residents still to answer (a resident on hospital hold counts as Yes and is not listed). */
export function unansweredNames(residents) {
  return active(residents).filter((r) => !r.status && !r.on_hold).map((r) => r.resident_name);
}
/** Residents with no answer yet. */
export function missingResidents(residents) { return active(residents).filter((r) => !r.status && !r.on_hold).map((r) => r.resident_id); }
/** Residents answered Needs attention or No who carry no problem yet (no task is ever blank). */
export function missingIssues(residents) { return active(residents).filter((r) => isFlagged(r.status) && problemCount(r) === 0).map((r) => r.resident_id); }
/** True when a medication row is started but not complete. */
export function hasIncompleteMed(residents) {
  return active(residents).some((r) => (isFlagged(r.status) && (r.meds || []).some((m) => !medComplete(m))) || (r.notices || []).some((n) => !noticeComplete(n)));
}
/**
 * EVERY row on the screen that is started but not complete, in the order she reads them: who it belongs to, which row
 * it is, and what she must do about it. The bottom of the page names these, so no row is ever a dead end. The set is
 * the same one hasIncompleteMed answers yes to, so the list is never empty while Submit waits, and never names a row
 * that is not blocking (a test pins that).
 *   action "move" -> the Move to problems button is on the row;  action "fix" -> finish it or remove it on the row.
 */
export function incompleteRows(residents) {
  const out = [];
  for (const r of active(residents)) {
    if (isFlagged(r.status)) {
      (r.meds || []).forEach((m, idx) => {
        if (medComplete(m)) return;
        out.push({ resident_id: r.resident_id, resident_name: r.resident_name, kind: "med", key: m.key,
          label: `Medication ${idx + 1}`, medication_name: String(m.medication_name || "").trim(), action: "fix" });
      });
    }
    (r.notices || []).forEach((n, idx) => {
      if (noticeComplete(n)) return;
      out.push({ resident_id: r.resident_id, resident_name: r.resident_name, kind: "notice", key: n.key,
        label: `Running low row ${idx + 1}`, medication_name: String(n.medication_name || "").trim(),
        action: canMoveNotice(r, n) ? "move" : "fix" });
    });
  }
  return out;
}
/** The one sentence the bottom of the page shows for one row of incompleteRows(). */
export function incompleteRowSentence(row) {
  const what = row.medication_name || row.label;
  return `${row.resident_name} - ${what}: ${row.action === "move" ? "Tap Move to problems." : "Finish it or remove it."}`;
}

export function canSubmit(residents) {
  const a = active(residents);
  // a home with no residents has nothing to check: the database re-reads the roster at submit, so an empty list can be submitted
  return missingResidents(residents).length === 0 && missingIssues(residents).length === 0 && !hasIncompleteMed(residents);
}
/** answered = residents with an answer; tasks = how many tasks the problems will make. */
export function counts(residents) {
  const a = active(residents);
  const orders = a.reduce((n, r) => n + (r.notices || []).filter((x) => x.order_now && noticeComplete(x)).length, 0);
  return { orders, total: a.length, answered: a.filter((r) => r.status || r.on_hold).length, tasks: a.reduce((n, r) => n + (isFlagged(r.status) ? problemCount(r) : 0), 0) };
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
  const o = Number(r.order_tasks_created || 0);
  const orders = o > 0 ? ` ${o} ${o === 1 ? "order task is" : "order tasks are"} due ${formatDay(r.order_tasks && r.order_tasks[0] && r.order_tasks[0].due_date)}.` : "";
  if (n === 0) return `Submitted. Nothing needs fixing, so no problem tasks were added.${orders}`;
  const due = r.tasks && r.tasks[0] && r.tasks[0].due_date ? ` Due ${formatDay(r.tasks[0].due_date)}.` : "";
  const urgent = Number(r.urgent_alerts || 0) > 0 ? " Leadership was alerted about the low supply." : "";
  return `Submitted. ${n} ${n === 1 ? "task was" : "tasks were"} added to your list.${due}${urgent}${orders}`;
}
