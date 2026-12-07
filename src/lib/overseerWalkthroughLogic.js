// Pure rules for the overseer walkthrough screens (testable in node).
export const STATUS_LABELS = {
  met: "Met",
  needs_attention: "Needs attention",
  not_met: "Not met",
  na: "N/A",
};
export const STATUS_ORDER = ["met", "needs_attention", "not_met", "na"];
export const CATEGORY_LABELS = {
  maintenance: "Maintenance", medications: "Medications", shopping: "Shopping", cleaning: "Cleaning",
  safety: "Safety", files: "Files", resident_care: "Resident care", training: "Training", rhythm: "Weekly routine",
};
export const NO_RESIDENT_PHOTO_NOTE = "Photos show the room or supplies, never a resident.";
export const PRACTICE_NOTE = "Practice walkthrough: nothing is real and nothing is sent to anyone.";
export const NOT_AVAILABLE = "Not available yet.";

// The maintenance-choice rules and showsHint live in walkthroughRoute.js (a leaf module, so walkthroughAnswers.js can read them without an import
// cycle) and are re-exported here, unchanged, so every older import keeps working.
export * from "./walkthroughRoute";

export const statusLabel = (s) => STATUS_LABELS[s] || "Not answered";
export const categoryLabel = (c) => CATEGORY_LABELS[c] || (c ? String(c).replace(/_/g, " ") : "Task");

/** Practice walkthroughs always send a NULL facility id. */
export const facilityArg = (isPractice, facilityId) => (isPractice ? null : facilityId || null);

// The answers map, person rows, blockers, counts and the save-queue helpers live in walkthroughAnswers.js and are re-exported here.
export * from "./walkthroughAnswers";

/** Storage key for one draft. `id` is the string from walkthroughDraftId() (or any test string). */
export const draftKey = (id) => `overseer-walkthrough-draft:${id}`;
export function saveDraft(storage, id, state) {
  try { storage?.setItem(draftKey(id), JSON.stringify(state)); } catch { /* ignore */ }
}
/**
 * True when a draft holds a per-person answer with no row_id. That is the shape drafts had BEFORE per-person rows (one name typed into one box
 * per item, kept under the item id): showing it now would put an unlabeled row on screen, and nothing is converted, so such a draft is dropped.
 * A person answer = one that carries a name (resident_label) or lives under a "<item>#<row>" key.
 */
export function hasUnlabeledPersonRows(draft) {
  const answers = draft && typeof draft === "object" ? draft.answers : null;
  if (!answers || typeof answers !== "object") return false;
  return Object.entries(answers).some(([key, a]) => !!a && typeof a === "object" && a.row_id == null && (key.includes("#") || "resident_label" in a));
}
export function loadDraft(storage, id) {
  try {
    const raw = storage?.getItem(draftKey(id));
    const d = raw ? JSON.parse(raw) : null;
    if (hasUnlabeledPersonRows(d)) { try { storage.removeItem(draftKey(id)); } catch { /* ignore */ } return null; } // old shape: dropped, not converted
    return d;
  } catch { return null; }
}
export function clearDraft(storage, id) {
  try { storage?.removeItem(draftKey(id)); } catch { /* ignore */ }
}

/**
 * Monday of the week holding `ymd` (a "YYYY-MM-DD" calendar date, already in Pacific time, e.g. from todayLA()).
 * Same rule as the database's overseer__week_start(): ISO weeks, Monday first. Pure date arithmetic in UTC, so the
 * phone's own time zone never moves the answer. Returns null for anything that is not a real date.
 */
export function weekStartOf(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ""));
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (Number.isNaN(d.getTime()) || d.getUTCDate() !== +m[3]) return null;
  const isoDow = d.getUTCDay() === 0 ? 7 : d.getUTCDay(); // Monday 1 ... Sunday 7
  d.setUTCDate(d.getUTCDate() - (isoDow - 1));
  return d.toISOString().slice(0, 10); // a UTC-built calendar date, not "today"
}

/** One draft per person, per home, per week: the same key every time the screen opens for that walkthrough. */
export function walkthroughDraftId({ userId, facilityId, isPractice, weekStart }) {
  const home = isPractice ? "practice" : facilityId || "none";
  return `${userId || "unknown"}:${home}:${weekStart || "none"}`;
}

/** Mondays to look in when the screen opens: this week, then the two before (the server accepts dates up to 14 days back). */
export function draftLookupWeeks(todayYmd) {
  const w = weekStartOf(todayYmd);
  if (!w) return [];
  const out = [w];
  for (const back of [7, 14]) {
    const d = new Date(`${w}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - back);
    out.push(d.toISOString().slice(0, 10)); // UTC-built calendar date
  }
  return out;
}

/** The newest draft for this person and home among the weeks above, with the key it was found under, or null. */
export function findWalkthroughDraft(storage, { userId, facilityId, isPractice, todayYmd }) {
  for (const weekStart of draftLookupWeeks(todayYmd)) {
    const id = walkthroughDraftId({ userId, facilityId, isPractice, weekStart });
    const d = loadDraft(storage, id);
    if (d && typeof d === "object") return { id, weekStart, draft: d };
  }
  return null;
}

/** Which screen to reopen on, from what the server says was already stamped. */
export function resumeStep(wt) {
  if (!wt) return "start";
  if (wt.departure_at) return "review";
  if (wt.arrival_at) return "items";
  return "arrival";
}

/** Wrap an async fn so concurrent/repeat calls run it only once. */
export function once(fn) {
  let p = null;
  return (...args) => { if (!p) p = Promise.resolve(fn(...args)); return p; };
}

export function submitSummary(res) {
  if (!res || res.ok === false) return res?.error || NOT_AVAILABLE;
  const t = res.tasks_created ?? 0, u = res.urgent_alerts ?? 0;
  const tasks = `${t} ${t === 1 ? "task was" : "tasks were"} created`;
  const alerts = u === 0 ? "No urgent alerts were sent." : `${u} urgent ${u === 1 ? "alert was" : "alerts were"} sent.`;
  return res.already_submitted ? "This walkthrough was already submitted. Nothing new was created." : `${tasks}. ${alerts}`;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-12-07" -> "Monday Dec 7" (calendar math only, no time zone involved). Anything else -> "". */
export function formatOpensOn(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
  if (!m) return "";
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (Number.isNaN(d.getTime()) || d.getUTCMonth() !== Number(m[2]) - 1) return "";
  return `${WEEKDAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

/** The sentence shown while Submit is switched off. Date comes from portal_opens_on, never hard-coded. */
export function submitLockedMessage(opensOn) {
  const when = formatOpensOn(opensOn);
  return when
    ? `Submit opens ${when}. Your answers are saved as a draft.`
    : "Submit opens when your portal opens. Your answers are saved as a draft.";
}

/**
 * Is Submit switched off? Practice is never locked. A real home is locked unless the access answer says the portal
 * is open (a missing answer counts as closed, so a failed lookup can never unlock Submit).
 * @returns {{locked:boolean, message:string}}
 */
export function submitGate({ isPractice = false, access = null } = {}) {
  if (isPractice) return { locked: false, message: "" };
  if (access && access.portal_open === true) return { locked: false, message: "" };
  return { locked: true, message: submitLockedMessage(access?.portal_opens_on) };
}
