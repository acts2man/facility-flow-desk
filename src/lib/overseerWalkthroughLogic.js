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

// ── Per-person rows (contract v1.5 addendum R1) ────────────────────────────────────────────────────────────────────────
// An item with per_resident = true holds one row per person. The database already allows many rows per item: it is unique on
// (walkthrough, item, lower(btrim(resident_label))). So the rows live in the same answers map as every other answer, under the key
// "<item id>#<row id>", and each one is sent as its own answer carrying its own resident_label. Items with per_resident = false
// keep the old key (the item id) and behave exactly as before.
export const LABEL_MAX = 60; // the database allows 60 (walkthrough_answer_label_len)
export const PERSON_NAME_WARNING = NO_FULL_NAMES_WARNING;
export const EMPTY_PERSON_ITEM = "No one is listed. This item stays unanswered. You can still submit.";
export const NAME_LOCKED_HINT = "This name is saved. To change it, remove the row and add the person again.";

/** Twin of the database's lower(btrim(resident_label)): two names are the same person when this is equal. */
export const normLabel = (s) => String(s ?? "").trim().toLowerCase();
export const cleanLabel = (s) => String(s ?? "").trim().slice(0, LABEL_MAX);
export const isPerPerson = (item) => !!item?.per_resident;
export const rowKey = (itemId, rowId) => `${itemId}#${rowId}`;
export function newRowId() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID().slice(0, 8);
  return Math.random().toString(36).slice(2, 10);
}
const isRow = (a) => !!a && a.row_id != null;
/** Every row of one item, in the order they were added (hidden "removed" rows included). */
export function rowsOf(map, itemId) {
  return Object.entries(map || {}).filter(([, a]) => a && a.item_id === itemId && isRow(a)).map(([key, a]) => ({ ...a, key }));
}
/** The rows the screen lists: removed rows are hidden. */
export const visibleRows = (map, itemId) => rowsOf(map, itemId).filter((r) => !r.removed);
const findByName = (map, itemId, name, exceptKey) => {
  const n = normLabel(name);
  return n ? rowsOf(map, itemId).find((r) => r.key !== exceptKey && normLabel(r.resident_label) === n) : undefined;
};

/** Add an empty row for one more person. */
export function addBlankRow(map, itemId, rowId = newRowId()) {
  const key = rowKey(itemId, rowId);
  return { map: { ...map, [key]: { item_id: itemId, row_id: rowId, resident_label: "", photo_paths: [] } }, key };
}
/**
 * Change one row. A saved row's name is locked: a name change is ignored once the row has been saved (the saved name is the
 * database key, so renaming would leave the old row behind).
 */
export function changeRow(map, key, patch) {
  const prev = map[key];
  if (!prev) return map;
  const next = { ...patch };
  if (prev.saved && "resident_label" in next) delete next.resident_label;
  if ("resident_label" in next) { next.resident_label = String(next.resident_label ?? "").slice(0, LABEL_MAX); next.named = false; }
  return { ...map, [key]: { ...prev, ...next, item_id: prev.item_id, row_id: prev.row_id } };
}
/**
 * Change one answer on a person row. Answering a row commits its name first (a phone does not always blur the name box when a
 * button is tapped), so the row can never be saved under half a name or under a name another row already has.
 * @returns {{map, key, droppedKey: string|null}}
 */
export function answerRow(map, key, patch) {
  if ("resident_label" in patch) return { map: changeRow(map, key, patch), key, droppedKey: null };
  const c = commitName(map, key);
  return { map: changeRow(c.map, c.key, patch), key: c.key, droppedKey: c.droppedKey };
}
const ANSWER_FIELDS = ["status", "note", "urgent", "photo_paths"];
/**
 * Settle a row's name (on leaving the box or pressing Enter). Same name as another row on the same item (ignoring case and
 * leading/trailing spaces) = the SAME person: that row is reused and this one is dropped, so the database's unique rule is never hit.
 * A name that was removed (saved, hidden, N/A) comes back as an empty, unanswered row; whatever this row already answered carries over.
 * @returns {{map, key, droppedKey: string|null, reused: boolean, restored: boolean}}
 */
export function commitName(map, key) {
  const row = map[key];
  if (!row) return { map, key, droppedKey: null, reused: false, restored: false };
  const label = cleanLabel(row.resident_label);
  const other = row.saved ? undefined : findByName(map, row.item_id, label, key);
  if (!other) {
    const settled = { ...row, resident_label: label, named: !!label };
    return { map: row.resident_label === label && !!row.named === !!label ? map : { ...map, [key]: settled }, key, droppedKey: null, reused: false, restored: false };
  }
  const { [key]: _gone, ...rest } = map;
  let kept = { ...other, named: true };
  const restored = !!other.removed;
  if (restored) kept = { ...kept, removed: false, status: undefined, note: "", urgent: false, photo_paths: [] };
  if (row.status) { // this row was already answered: that newer answer wins
    for (const f of ANSWER_FIELDS) if (row[f] !== undefined) kept[f] = row[f];
  }
  return { map: { ...rest, [other.key]: stripKey(kept) }, key: other.key, droppedKey: key, reused: true, restored };
}
/** Settle every name still being typed (before leaving the items step), so no answered row is left unsaved for want of a tap away. */
export function commitAllNames(map) {
  let cur = map; const touch = []; const drop = [];
  for (const key of Object.keys(map || {})) {
    const a = cur[key];
    if (!a || a.row_id == null || a.named || a.saved || !cleanLabel(a.resident_label)) continue;
    const r = commitName(cur, key);
    cur = r.map; touch.push(r.key); if (r.droppedKey) drop.push(r.droppedKey);
  }
  return { map: cur, touch, drop };
}
function stripKey(r) { const { key: _k, ...rest } = r; return rest; }
/**
 * Remove a row. Never saved = deleted outright. Saved = it cannot be deleted from here, so it is re-saved as N/A (no task is made
 * from N/A), hidden, and its note, photos and urgent flag are cleared (an urgent N/A would be refused at Submit).
 * @returns {{map, key, deleted: boolean}}
 */
export function removeRow(map, key) {
  const row = map[key];
  if (!row) return { map, key, deleted: false };
  if (!row.saved) { const { [key]: _gone, ...rest } = map; return { map: rest, key, deleted: true }; }
  return { map: { ...map, [key]: { ...row, removed: true, status: "na", note: "", urgent: false, photo_paths: [] } }, key, deleted: false };
}

const hasName = (a) => !!cleanLabel(a.resident_label);
/** [key, answer] pairs that can be sent: answered, and a person row must have a name. */
function sendable(map) {
  const out = [];
  for (const [key, a] of Object.entries(map || {})) {
    if (!a || !a.item_id || !a.status) continue;
    if (isRow(a) && !(hasName(a) && (a.named || a.saved))) continue;
    out.push([key, a]);
  }
  // Two rows with the same name would overwrite each other in the database: send the later one only.
  const seen = new Map();
  for (const [key, a] of out) if (isRow(a)) seen.set(`${a.item_id}|${normLabel(a.resident_label)}`, key);
  return out.filter(([key, a]) => !isRow(a) || seen.get(`${a.item_id}|${normLabel(a.resident_label)}`) === key);
}
const toWire = (a) => {
  const w = { item_id: a.item_id, status: a.status, note: a.note, urgent: !!a.urgent, photo_paths: a.photo_paths || [] };
  if (isRow(a)) w.resident_label = cleanLabel(a.resident_label);
  return w;
};
export const answersToArray = (map) => sendable(map).map(([, a]) => toWire(a));

/** After a successful save: forget what was sent, but only if the row has not changed since (a change made while saving stays queued). */
export function clearSent(dirty, snapshot) {
  const out = { ...(dirty || {}) };
  for (const [k, v] of Object.entries(snapshot || {})) if (out[k] === v) delete out[k];
  return out;
}
/** After a successful save: rows that were sent are now saved (their names lock). */
export function markSaved(map, snapshot) {
  const out = { ...map };
  for (const [key, sent] of sendable(snapshot)) {
    const cur = out[key];
    if (cur && isRow(cur) && !cur.saved && cur.named && normLabel(cur.resident_label) === normLabel(sent.resident_label)) out[key] = { ...cur, saved: true };
  }
  return out;
}
/**
 * A row that was sent while the person pressed Remove: the screen already dropped it, but the database now holds it. Returns the
 * hidden N/A rows that must be sent next so it does not turn into a task at Submit.
 */
export function orphanTombstones(snapshot, currentMap) {
  const out = {};
  const cur = currentMap || {};
  for (const [key, a] of sendable(snapshot)) {
    if (!isRow(a)) continue;
    const now = cur[key];
    if (now && normLabel(now.resident_label) === normLabel(a.resident_label)) continue; // still there (or already hidden as removed) under the name that was sent
    // Gone, or renamed while the save was in flight: the name that was sent is in the database as a row nobody lists.
    const k = now ? `${key}!${normLabel(a.resident_label)}` : key;
    out[k] = { ...a, row_id: now ? `${a.row_id}!old` : a.row_id, removed: true, saved: true, named: true, status: "na", note: "", urgent: false, photo_paths: [] };
  }
  return out;
}

/** What stops someone moving on from this item, or null. */
export function itemBlocker(item, answer) {
  if (!answer || !answer.status) return null;
  if (item.photo_requirement === "required" && !(answer.photo_paths && answer.photo_paths.length)) {
    return "This item needs a photo before you can move on.";
  }
  return null;
}
/** The same, for one person row: a named row, a name no other row uses, and the photo rule. */
export function rowBlocker(item, row, siblings = []) {
  if (!row || !row.status || row.removed) return null;
  if (!hasName(row)) return "Type a first name or room for this row.";
  const n = normLabel(row.resident_label);
  if (siblings.some((r) => r.key !== row.key && !r.removed && normLabel(r.resident_label) === n)) return "Another row on this item already has this name.";
  return itemBlocker(item, row);
}
export function firstBlocker(items, map) {
  for (const it of items || []) {
    if (isPerPerson(it)) {
      const rows = visibleRows(map, it.id);
      for (const r of rows) {
        const b = rowBlocker(it, r, rows);
        if (b) return { item: it, message: b };
      }
      continue;
    }
    const b = itemBlocker(it, (map || {})[it.id]);
    if (b) return { item: it, message: b };
  }
  return null;
}
/** Required-photo items that are not answered at all also block, since a photo is mandatory. */
export function missingRequiredPhoto(items, map) {
  return (items || []).filter((it) => it.photo_requirement === "required" && !((map || {})[it.id]?.photo_paths || []).length);
}

/** Counts per answer. A person row counts as one answer each; a person item with nobody listed counts as one unanswered item. */
export function reviewCounts(items, map) {
  const c = { met: 0, needs_attention: 0, not_met: 0, na: 0, unanswered: 0, urgent: 0 };
  const tally = (a) => {
    if (!a || !a.status) c.unanswered += 1; else c[a.status] += 1;
    if (a?.urgent) c.urgent += 1;
  };
  for (const it of items || []) {
    if (isPerPerson(it)) {
      const rows = visibleRows(map, it.id);
      if (!rows.length) c.unanswered += 1; else rows.forEach(tally);
      continue;
    }
    tally((map || {})[it.id]);
  }
  return c;
}
/** A person item is done when someone is listed and every listed person has an answer. */
export function itemDone(item, map) {
  if (isPerPerson(item)) {
    const rows = visibleRows(map, item.id);
    return rows.length > 0 && rows.every((r) => !!r.status);
  }
  return !!(map || {})[item.id]?.status;
}
export function sectionProgress(items, map) {
  const total = (items || []).length;
  const done = (items || []).filter((it) => itemDone(it, map)).length;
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

export const draftKey = (clientKey) => `overseer-walkthrough-draft:${clientKey}`;
export function saveDraft(storage, clientKey, state) {
  try { storage?.setItem(draftKey(clientKey), JSON.stringify(state)); } catch { /* ignore */ }
}
export function loadDraft(storage, clientKey) {
  try { const raw = storage?.getItem(draftKey(clientKey)); return raw ? JSON.parse(raw) : null; } catch { return null; }
}
export function clearDraft(storage, clientKey) {
  try { storage?.removeItem(draftKey(clientKey)); } catch { /* ignore */ }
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
