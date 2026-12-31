// Answer helpers for the overseer walkthrough: the answers map, person rows (contract v1.5 addendum R1), blockers, counts and the
// pieces of the save queue. Pure functions, no React, no network. Importable by name from here; "@/lib/overseerWalkthroughLogic"
// re-exports every name below, so older imports keep working.
import { showsRouteChoice, pickedRoute, ROUTE_MISSING_MESSAGE } from "./walkthroughRoute"; // leaf module: no import cycle with overseerWalkthroughLogic
export const NO_FULL_NAMES_WARNING = "No full names. Use first name or room.";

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

/**
 * The answers the SERVER holds for a walkthrough (walkthrough_get's `answers`), merged UNDER the ones on this phone: this phone wins.
 * Needed when a started walkthrough is opened on a phone with no saved copy (another phone, a cleared browser): without it the screen
 * showed no answers, check-out said nothing was answered, and the visit looked like it had started over (Kristine, Home #28, 2026-12-22).
 * A server answer with a resident_label is a person row: it becomes a saved, named row (its name is locked, as after any save); when this
 * phone already has a row for the same item and name, the phone's row is kept. Nothing returned here is queued to be sent again.
 */
export function withServerAnswers(serverArr, localMap) {
  const out = { ...(localMap || {}) };
  const localRowNames = new Set(Object.values(out).filter((a) => a && a.row_id != null).map((a) => `${a.item_id}|${String(a.resident_label ?? "").trim().toLowerCase()}`));
  let n = 0;
  for (const a of serverArr || []) {
    if (!a?.item_id || !a.status) continue;
    const base = { item_id: a.item_id, status: a.status, note: a.note ?? "", urgent: !!a.urgent, photo_paths: a.photo_paths || [] };
    if (a.maintenance_route != null) base.maintenance_route = a.maintenance_route;
    if (a.form_issue) base.form_issue = a.form_issue;
    const label = String(a.resident_label ?? "").trim();
    if (label) {
      if (localRowNames.has(`${a.item_id}|${label.toLowerCase()}`)) continue;
      const rowId = `s${String(a.id || n).replace(/-/g, "").slice(0, 8)}${n}`;
      out[`${a.item_id}#${rowId}`] = { ...base, row_id: rowId, resident_label: label, named: true, saved: true };
      n += 1;
    } else if (!out[a.item_id]) {
      out[a.item_id] = base;
    }
  }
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
const ANSWER_FIELDS = ["status", "note", "urgent", "photo_paths", "maintenance_route", "form_issue"];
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
  if (restored) kept = { ...kept, removed: false, status: undefined, note: "", urgent: false, photo_paths: [], form_issue: null };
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
  return { map: { ...map, [key]: { ...row, removed: true, status: "na", note: "", urgent: false, photo_paths: [], form_issue: null } }, key, deleted: false };
}

const hasName = (a) => !!cleanLabel(a.resident_label);
/** A Met answer taken back with the section's untick (2026-12-29): no status, sent once as a "clear" so the server forgets it. */
export const isCleared = (a) => !!a && !a.status && a.cleared === true;
/** [key, answer] pairs that can be sent: answered (or cleared), and a person row must have a name. */
function sendable(map) {
  const out = [];
  for (const [key, a] of Object.entries(map || {})) {
    if (!a || !a.item_id || !(a.status || isCleared(a))) continue;
    if (isRow(a) && !(hasName(a) && (a.named || a.saved))) continue;
    out.push([key, a]);
  }
  // Two rows with the same name would overwrite each other in the database: send the later one only.
  const seen = new Map();
  for (const [key, a] of out) if (isRow(a)) seen.set(`${a.item_id}|${normLabel(a.resident_label)}`, key);
  return out.filter(([key, a]) => !isRow(a) || seen.get(`${a.item_id}|${normLabel(a.resident_label)}`) === key);
}
const toWire = (a) => {
  if (isCleared(a)) return isRow(a) ? { item_id: a.item_id, clear: true, resident_label: cleanLabel(a.resident_label) } : { item_id: a.item_id, clear: true };
  const w = { item_id: a.item_id, status: a.status, note: a.note, urgent: !!a.urgent, photo_paths: a.photo_paths || [] };
  if (isRow(a)) w.resident_label = cleanLabel(a.resident_label);
  // The maintenance choice (null is sent on purpose: it clears a stale pick on the server).
  if (a.maintenance_route !== undefined) w.maintenance_route = a.maintenance_route;
  // A form's choice (Missing / Out of date / Worn). The server keeps it only on a form answered Needs attention or Not met and
  // clears it on every other save, so it is sent with each save of that answer (migration 20261218160500).
  if (a.form_issue) w.form_issue = a.form_issue;
  return w;
};
export const answersToArray = (map) => sendable(map).map(([, a]) => toWire(a));
/**
 * Keep only the answers whose item is in the list of items the server is offering today (`ids`: an array or a Set of item ids).
 * The server refuses a whole save when one answer names an item that is no longer offered (for example the old hot-water item once
 * it is swapped for the kitchen and bathroom ones), so a draft restored from this phone must not carry such an answer into the
 * send. The answer is NOT deleted: it stays in the on-phone draft and on screen history; it is just not sent. With no list (or an
 * empty one, meaning the items have not loaded) the map is returned as it was.
 */
export function onlyKnownItems(map, ids) {
  const known = ids instanceof Set ? ids : new Set(ids || []);
  if (!known.size) return map || {};
  const out = {};
  for (const [k, a] of Object.entries(map || {})) if (!a || !a.item_id || known.has(a.item_id)) out[k] = a;
  return out;
}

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

// ── The photo rule (owner rule, 2026-12-11) ───────────────────────────────────────────────────────────────────────────
// Three settings on the item, the SQL twin of public.walkthrough_item.photo_requirement and of the one condition in
// walkthrough_submit:
//   "optional"             a photo is never needed.
//   "required"             a photo is needed on every answer EXCEPT N/A (owner decision 2026-12-11: N/A with no photo is
//                          allowed, exactly as the server has always allowed it at Submit). An item that has not been
//                          answered yet still owes its photo, as it always has.
//   "required_if_problem"  a photo is needed only while the answer is Needs attention or Not met. Met and N/A are
//                          exempt, so changing a problem answer to Met lifts the requirement - photos already taken are
//                          kept, because nothing here removes a path from photo_paths.
//   "always"               a photo is needed on EVERY answer, N/A included, and the item must be answered before Submit (owner
//                          rule 2026-12-29: the main front and back photos of the home, "no matter what, met or not met").
export const PHOTO_OPTIONAL = "optional";
export const PHOTO_REQUIRED = "required";
export const PHOTO_REQUIRED_IF_PROBLEM = "required_if_problem";
export const PHOTO_ALWAYS = "always";
export const PHOTO_REQUIREMENTS = [PHOTO_OPTIONAL, PHOTO_REQUIRED, PHOTO_REQUIRED_IF_PROBLEM, PHOTO_ALWAYS];
/** The two answers that count as a problem. Same pair as walkthrough_submit and the force_urgent trigger. */
export const PROBLEM_STATUSES = ["needs_attention", "not_met"];
/** The stored value of the N/A answer. The server skips every photo check for it. */
export const NOT_APPLICABLE = "na";
// Says what to DO, not only what is wrong: a photo that failed to upload or could not be shrunk leaves this item with no photo, and
// this is the line that shows beside Submit while it does (PhotoCapture shows the reason next to the photo itself).
export const PHOTO_BLOCKER_MESSAGE = "This item needs a photo before you can move on. Tap Take photo on it; if the last photo showed an error, tap \"Take or choose another photo\".";

/** Does this item need a photo for the answer it carries right now? */
export function photoRequired(item, answer) {
  const req = item?.photo_requirement;
  if (req === PHOTO_ALWAYS) return true;
  if (req === PHOTO_REQUIRED) return answer?.status !== NOT_APPLICABLE;
  if (req === PHOTO_REQUIRED_IF_PROBLEM) return PROBLEM_STATUSES.includes(answer?.status);
  return false;
}
/** The same, and no photo has been taken: this is what blocks. */
export function photoMissing(item, answer) {
  return photoRequired(item, answer) && !(answer?.photo_paths && answer.photo_paths.length);
}
/** The label on the camera button: "(required)" only while a photo is actually needed for the current answer. */
export const photoButtonLabel = (item, answer) =>
  photoRequired(item, answer) ? "Take photo (required)" : "Take photo (optional)";

/** An "always" item (the main front / back photo) that has no answer yet: it still stops Continue and Submit. */
export const ALWAYS_PHOTO_MISSING_MESSAGE = "The main photo of this side of the home is needed on every visit. Answer this item and take the photo.";
/** A whole-room photo item (owner rule 2026-12-29: one whole-room picture in every room section) with no answer yet. */
export const ROOM_PHOTO_MISSING_MESSAGE = "A whole-room photo of this room is needed on every visit. Answer this item and take the photo.";
/** The front (EF00) and back (RX00) photos keep their own wording; every other "always" item is a room photo. */
export const SIDE_OF_HOME_PHOTO_ITEMS = ["EF00", "RX00"];
function unansweredAlways(item, answer) {
  return item?.photo_requirement === PHOTO_ALWAYS && !answer?.status;
}
function alwaysMissingMessage(item) {
  return SIDE_OF_HOME_PHOTO_ITEMS.includes(item?.code) ? ALWAYS_PHOTO_MISSING_MESSAGE : ROOM_PHOTO_MISSING_MESSAGE;
}

/** What stops someone moving on from this item, or null. */
export function itemBlocker(item, answer) {
  if (!answer || !answer.status) return null;
  if (photoMissing(item, answer)) return PHOTO_BLOCKER_MESSAGE;
  if (showsRouteChoice(item, answer) && !pickedRoute(answer)) return ROUTE_MISSING_MESSAGE;
  return null;
}
/**
 * Wording for a "one row each" item that is not about people. The hot-water-at-each-bathroom item (code P21B) uses the same
 * row machinery as the person items, with one row per bathroom, so its boxes say "bathroom", never "first name or room".
 * Every other item keeps the person wording.
 */
export const ROW_WORDING_BY_CODE = {
  P21B: {
    addLabel: "Add another bathroom",
    namePlaceholder: "Bathroom (for example Hall bath)",
    emptyText: "No bathroom is listed. Add one row for each bathroom, and test the hot water at each one.",
    warning: "One row for each bathroom. Use the bathroom's name or room, not a person's name.",
    needName: "Type the bathroom's name for this row (for example Hall bath).",
    dupName: "Another row on this item already has this bathroom name.",
  },
  SR02: {
    addLabel: "Add another caregiver room",
    namePlaceholder: "Caregiver room (for example Caregiver room 2)",
    emptyText: "No caregiver room is listed. Add one row for each caregiver room.",
    warning: "One row for each caregiver room. Use the room's name, not a person's name.",
    needName: "Type the caregiver room's name for this row (for example Caregiver room 1).",
    dupName: "Another row on this item already has this caregiver room name.",
  },
};
export const rowWording = (item) => ROW_WORDING_BY_CODE[item?.code] || null;

/** The same, for one person row: a named row, a name no other row uses, and the photo rule. */
export function rowBlocker(item, row, siblings = []) {
  if (!row || !row.status || row.removed) return null;
  const w = rowWording(item);
  if (!hasName(row)) return w?.needName || "Type a first name or room for this row.";
  const n = normLabel(row.resident_label);
  if (siblings.some((r) => r.key !== row.key && !r.removed && normLabel(r.resident_label) === n)) return w?.dupName || "Another row on this item already has this name.";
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
    const a = (map || {})[it.id];
    const b = unansweredAlways(it, a) ? alwaysMissingMessage(it) : itemBlocker(it, a);
    if (b) return { item: it, message: b };
  }
  return null;
}
/**
 * EVERY thing that stops Submit, in the order the items appear, not only the first. Each entry is
 * { item, rowKey, rowLabel, message }: rowKey / rowLabel are set for a person row (the row to jump to and its name), null otherwise.
 * firstBlocker() is the first of these; the two use the same rules, so the list is empty exactly when Submit is open.
 */
export function allBlockers(items, map) {
  const out = [];
  for (const it of items || []) {
    if (isPerPerson(it)) {
      const rows = visibleRows(map, it.id);
      for (const r of rows) {
        const b = rowBlocker(it, r, rows);
        if (b) out.push({ item: it, rowKey: r.key, rowLabel: hasName(r) ? String(r.resident_label).trim() : "", message: b });
      }
      continue;
    }
    const a = (map || {})[it.id];
    const b = unansweredAlways(it, a) ? alwaysMissingMessage(it) : itemBlocker(it, a);
    if (b) out.push({ item: it, rowKey: null, rowLabel: "", message: b });
  }
  return out;
}
/**
 * Items that still owe a photo, the unanswered ones included. A "required" item owes one even with no answer yet (that is
 * how it has always behaved); a "required_if_problem" item owes one only once the answer is a problem.
 */
export function missingRequiredPhoto(items, map) {
  return (items || []).filter((it) => photoMissing(it, (map || {})[it.id]));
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
