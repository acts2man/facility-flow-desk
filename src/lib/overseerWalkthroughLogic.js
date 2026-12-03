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
export const NO_FULL_NAMES_WARNING = "No full names. Use first name or room.";
export const PRACTICE_NOTE = "Practice walkthrough: nothing is real and nothing is sent to anyone.";
export const NOT_AVAILABLE = "Not available yet.";

export const statusLabel = (s) => STATUS_LABELS[s] || "Not answered";
export const categoryLabel = (c) => CATEGORY_LABELS[c] || (c ? String(c).replace(/_/g, " ") : "Task");
export const showsHint = (status) => status === "needs_attention" || status === "not_met";

/** Practice walkthroughs always send a NULL facility id. */
export const facilityArg = (isPractice, facilityId) => (isPractice ? null : facilityId || null);

/** Merge a partial answer into the map keyed by item id. */
export function mergeAnswer(map, itemId, patch) {
  const prev = map[itemId] || { item_id: itemId };
  return { ...map, [itemId]: { ...prev, ...patch, item_id: itemId } };
}
/** Merge server answers (array) under local ones: local wins. */
export function mergeAnswers(serverArr, localMap) {
  const out = {};
  for (const a of serverArr || []) if (a?.item_id) out[a.item_id] = { ...a, photo_paths: a.photo_paths || [] };
  for (const [k, v] of Object.entries(localMap || {})) out[k] = { ...(out[k] || {}), ...v };
  return out;
}
export const answersToArray = (map) => Object.values(map || {}).filter((a) => a && a.item_id && a.status);

/** What stops someone moving on from this item, or null. */
export function itemBlocker(item, answer) {
  if (!answer || !answer.status) return null;
  if (item.photo_requirement === "required" && !(answer.photo_paths && answer.photo_paths.length)) {
    return "This item needs a photo before you can move on.";
  }
  return null;
}
export function firstBlocker(items, map) {
  for (const it of items || []) {
    const b = itemBlocker(it, (map || {})[it.id]);
    if (b) return { item: it, message: b };
  }
  return null;
}
/** Required-photo items that are not answered at all also block, since a photo is mandatory. */
export function missingRequiredPhoto(items, map) {
  return (items || []).filter((it) => it.photo_requirement === "required" && !((map || {})[it.id]?.photo_paths || []).length);
}

export function reviewCounts(items, map) {
  const c = { met: 0, needs_attention: 0, not_met: 0, na: 0, unanswered: 0, urgent: 0 };
  for (const it of items || []) {
    const a = (map || {})[it.id];
    if (!a || !a.status) c.unanswered += 1; else c[a.status] += 1;
    if (a?.urgent) c.urgent += 1;
  }
  return c;
}
export function sectionProgress(items, map) {
  const total = (items || []).length;
  const done = (items || []).filter((it) => (map || {})[it.id]?.status).length;
  return { done, total };
}
export function groupSections(items) {
  const sorted = [...(items || [])].sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));
  const out = [];
  for (const it of sorted) {
    let s = out.find((x) => x.section === it.section);
    if (!s) { s = { section: it.section, label: it.section_label || it.section, items: [] }; out.push(s); }
    s.items.push(it);
  }
  return out;
}

/** Storage key for one draft. `id` is the string from walkthroughDraftId() (or any test string). */
export const draftKey = (id) => `overseer-walkthrough-draft:${id}`;
export function saveDraft(storage, id, state) {
  try { storage?.setItem(draftKey(id), JSON.stringify(state)); } catch { /* ignore */ }
}
export function loadDraft(storage, id) {
  try { const raw = storage?.getItem(draftKey(id)); return raw ? JSON.parse(raw) : null; } catch { return null; }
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
