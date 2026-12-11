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

/** "1 day", "0 days", "9 days". The screen said "1 days is a problem"; an overseer reads that as a typo and distrusts the rest. */
export function dayCount(n) {
  return `${n} ${Number(n) === 1 ? "day" : "days"}`;
}
export const ISSUE_MAX = 40;
export const MEDICATION_MAX = 100;
export const ROW_NOTE_MAX = 300;
export const DAYS_CODE = "MAR5";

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
  if (d < DAYS_MET_AT) return `${dayCount(d)} is a problem, not a notice. Put it under the problems above.`;
  if (d > NOTICE_MAX) return `A notice is for ${DAYS_MET_AT} to ${NOTICE_MAX} days of supply. ${NOTICE_MAX + 1} or more days needs nothing.`;
  return "";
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
 * THE ROW'S OWN ADDRESS ON THE SCREEN. One id per medication row and per notice row, so the message at the
 * bottom can carry a tap that jumps straight to the row it is talking about. `key` is the row's React key,
 * which is stable for as long as the row is on screen; it is never sent to the database.
 */
export function rowDomId(residentId, kind, key) {
  return `mar-row-${residentId}-${kind}-${key}`;
}

/**
 * EVERY ROW THAT IS HOLDING SUBMIT BACK, in screen order, each with the resident's name, which row it is,
 * and one plain sentence saying what to do about it.
 *
 * WHY. The bottom of the screen used to say only "Finish or remove the medication rows that are not
 * complete." - no resident, no row, no way to get there, and only ever one line however many rows were
 * wrong. An Administrator Overseer read "remove" as an instruction and deleted rows she had just typed
 * (Troy's screenshot, Home #16: a resident answered Yes with two "running low soon" rows at 1 and 0 days
 * left, Submit greyed out).
 *
 * THIS DECIDES NOTHING. Which rows block Submit is still `hasIncompleteMed` / `canSubmit`, unchanged, and
 * the three tests that something blocks are still `medComplete`, `noticeComplete` and `isFlagged` - the
 * same three this function reads. `marCheckBlocked.test.js` runs a table over both and fails if the set of
 * blocking rows here ever stops matching the set Submit waits on.
 */
export function blockingRows(residents) {
  const out = [];
  for (const r of active(residents)) {
    const name = r.resident_name || "This resident";
    // A medication row only counts while the resident is answered Needs attention or No: a Yes clears the list.
    if (isFlagged(r.status)) {
      (r.meds || []).forEach((m, i) => {
        if (medComplete(m)) return;
        out.push({
          residentId: r.resident_id, residentName: name, kind: "med", rowKey: m.key, position: i + 1,
          domId: rowDomId(r.resident_id, "med", m.key),
          rowLabel: medRowLabel(m, i + 1), sentence: medSentence(name, m),
        });
      });
    }
    // A notice row counts whatever the answer is - that is why a resident answered Yes can still be blocked.
    (r.notices || []).forEach((n, i) => {
      if (noticeComplete(n)) return;
      out.push({
        residentId: r.resident_id, residentName: name, kind: "notice", rowKey: n.key, position: i + 1,
        domId: rowDomId(r.resident_id, "notice", n.key),
        rowLabel: noticeRowLabel(n, i + 1), sentence: noticeSentence(name, n),
      });
    });
  }
  return out;
}

/** "Lisinopril" when it is typed, else "medication 2" / "running low row 2" so the row can still be named. */
function medRowLabel(m, position) {
  const typed = String(m?.medication_name || "").trim();
  return typed ? `medication "${typed}"` : `medication row ${position}`;
}
function noticeRowLabel(n, position) {
  const typed = String(n?.medication_name || "").trim();
  return typed ? `running low row for "${typed}"` : `running low row ${position}`;
}

/** One sentence for a medication (problem) row that is not finished. */
function medSentence(name, m) {
  const raw = String(m?.days ?? "").trim();
  if (!String(m?.medication_name || "").trim()) {
    return `Type the medication name for ${name}, or remove the row.`;
  }
  if (raw === "") {
    return `Type how many days of supply are left for ${name}, or remove the row.`;
  }
  const d = parseDays(m.days);
  if (d === null) {
    return `Type a whole number of days, 0 or more, for ${name}, or remove the row.`;
  }
  // d >= DAYS_MET_AT is the only remaining way medComplete can be false here.
  const asNotice = d <= NOTICE_MAX
    ? ` ${DAYS_MET_AT} to ${NOTICE_MAX} days belongs in a "running low soon" row instead.`
    : "";
  return `${dayCount(d)} is not a problem, so this row cannot stay under ${name}'s problems - remove it.${asNotice}`;
}

/** One sentence for a "running low soon" (notice) row that is not finished. */
function noticeSentence(name, n) {
  const raw = String(n?.days ?? "").trim();
  if (!String(n?.medication_name || "").trim()) {
    return `Type the medication name for ${name}, or remove the row.`;
  }
  if (raw === "") {
    return `Type how many days of supply are left for ${name} (${DAYS_MET_AT} to ${NOTICE_MAX}), or remove the row.`;
  }
  const d = parseDays(n.days);
  if (d === null) {
    return `Type a whole number of days, 0 or more, for ${name}, or remove the row.`;
  }
  if (d < DAYS_MET_AT) {
    // Troy's screenshot. Keep the typing: answer the resident Needs attention or No and move it up, do not delete it.
    return `${dayCount(d)} left is a problem, not a notice - answer ${name} "Needs attention" or "No" and type this medication under her problems, or remove the row.`;
  }
  return `${dayCount(d)} is enough that nothing is needed, so remove this row for ${name} (a notice is for ${DAYS_MET_AT} to ${NOTICE_MAX} days).`;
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
