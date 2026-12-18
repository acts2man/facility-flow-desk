// Option B walkthrough layout (owner decision 2026-12-18): the numbered section map, one section at a time, and the
// resident sections grouped BY PERSON (tap a name, tick only what needs work, "Everything else is met").
// Pure functions, no React, no network. The answers map and its rows are the ones in walkthroughAnswers.js; nothing here
// changes how an answer is stored or sent: a resident's tick is still one person row on one item.
import {
  visibleRows, rowsOf, addBlankRow, changeRow, commitName, cleanLabel, normLabel, isPerPerson, itemDone, sectionProgress,
  PROBLEM_STATUSES,
} from "./walkthroughAnswers";

/**
 * "One row each" items whose rows are NOT residents: F02 (one row per employee file), P21B (one row per bathroom) and
 * SR02 (one row per caregiver room).
 * They keep the typed-name rows (PersonRows) and are never filled with resident names.
 */
export const NOT_RESIDENT_ROW_CODES = ["F02", "P21B", "SR02"];

/** A per-person item whose rows are the home's residents. */
export const isResidentItem = (item) => isPerPerson(item) && !NOT_RESIDENT_ROW_CODES.includes(item?.code);

/** Does this section list residents (Resident Check, Resident Care, Forms)? */
export const isResidentSection = (sectionItems) => (sectionItems || []).some(isResidentItem);

/** Every resident named on any resident item of the section, in the order first listed (removed rows left out). */
export function residentNames(sectionItems, map) {
  const out = [];
  const seen = new Set();
  for (const it of sectionItems || []) {
    if (!isResidentItem(it)) continue;
    for (const r of visibleRows(map, it.id)) {
      const label = cleanLabel(r.resident_label);
      const n = normLabel(label);
      if (!n || seen.has(n)) continue;
      seen.add(n);
      out.push(label);
    }
  }
  return out;
}

/** The visible row for this person on this item, or undefined. */
export function findPersonRow(map, itemId, name) {
  const n = normLabel(name);
  return visibleRows(map, itemId).find((r) => normLabel(r.resident_label) === n);
}

/**
 * The row for this person on this item, made (or brought back, if it was removed) when it is missing.
 * @returns {{map, key}}
 */
export function ensurePersonRow(map, itemId, name) {
  const found = findPersonRow(map, itemId, name);
  if (found) return { map, key: found.key };
  const r = addBlankRow(map, itemId);
  const c = commitName(changeRow(r.map, r.key, { resident_label: cleanLabel(name) }), r.key);
  return { map: c.map, key: c.key };
}

/**
 * Where one resident stands in a section.
 *   total     resident items in the section
 *   answered  of those, how many have an answer for this person
 *   marks     { itemId: status } for the items ticked as needing work or N/A (Met is not a tick)
 *   problems  Needs attention + Not met
 *   done      every item answered; started = something answered but not all
 */
export function residentState(sectionItems, map, name) {
  const its = (sectionItems || []).filter(isResidentItem);
  const marks = {};
  let answered = 0;
  let problems = 0;
  for (const it of its) {
    const row = findPersonRow(map, it.id, name);
    const s = row?.status;
    if (!s) continue;
    answered += 1;
    if (s !== "met") marks[it.id] = s;
    if (PROBLEM_STATUSES.includes(s)) problems += 1;
  }
  const total = its.length;
  return { total, answered, marks, problems, done: total > 0 && answered === total, started: answered > 0 && answered < total };
}

/** The resident's one note: the first note found on their rows in this section (every row carries the same note). */
export function residentNote(sectionItems, map, name) {
  for (const it of (sectionItems || []).filter(isResidentItem)) {
    const row = findPersonRow(map, it.id, name);
    if (row?.note) return row.note;
  }
  return "";
}

/** The resident's photos: every photo on any of their rows in this section, once each, in the order first seen. */
export function residentPhotos(sectionItems, map, name) {
  const out = [];
  for (const it of (sectionItems || []).filter(isResidentItem)) {
    for (const p of findPersonRow(map, it.id, name)?.photo_paths || []) if (!out.includes(p)) out.push(p);
  }
  return out;
}

/** The section's items that are not per resident ("For the whole home"), and the typed-row items (F02, P21B). */
export const homeItemsOf = (sectionItems) => (sectionItems || []).filter((it) => !isPerPerson(it));
export const rowItemsOf = (sectionItems) => (sectionItems || []).filter((it) => isPerPerson(it) && !isResidentItem(it));

/** Where the whole-home items of a section stand: answered / total / started / done / problems. */
export function homeState(sectionItems, map) {
  const its = homeItemsOf(sectionItems);
  let answered = 0;
  let problems = 0;
  for (const it of its) {
    const s = (map || {})[it.id]?.status;
    if (s) answered += 1;
    if (PROBLEM_STATUSES.includes(s)) problems += 1;
  }
  return { total: its.length, answered, problems, done: its.length > 0 && answered === its.length, started: answered > 0 && answered < its.length };
}

/** Problems (Needs attention + Not met) anywhere in a section, person rows included. */
export function sectionProblems(sectionItems, map) {
  let n = 0;
  for (const it of sectionItems || []) {
    if (isPerPerson(it)) n += visibleRows(map, it.id).filter((r) => PROBLEM_STATUSES.includes(r.status)).length;
    else if (PROBLEM_STATUSES.includes((map || {})[it.id]?.status)) n += 1;
  }
  return n;
}

/**
 * One line per section for the map. The number is the section's place in this home's list, so it never moves while she works.
 * state: "open" (nothing answered), "started", "done".
 */
export function mapRows(sections, map) {
  return (sections || []).map((s, i) => {
    const p = sectionProgress(s.items, map);
    const anyAnswered = s.items.some((it) => (isPerPerson(it) ? rowsOf(map, it.id).some((r) => !r.removed && r.status) : !!(map || {})[it.id]?.status));
    const state = p.total > 0 && p.done === p.total ? "done" : anyAnswered ? "started" : "open";
    const people = residentNames(s.items, map).length;
    const resident = isResidentSection(s.items);
    const count = resident ? `${people} ${people === 1 ? "resident" : "residents"}` : `${s.items.length} ${s.items.length === 1 ? "question" : "questions"}`;
    return { section: s.section, label: s.label, n: i + 1, state, problems: sectionProblems(s.items, map), count, done: p.done, total: p.total };
  });
}

/** Where "Continue" on the map goes: the first section started but not done, else the first not started. null when all are done. */
export function continueTarget(rows) {
  return (rows || []).find((r) => r.state === "started") || (rows || []).find((r) => r.state === "open") || null;
}

/**
 * Pressing Next on a section that was started but not finished flashes "Everything else is met" once (owner rule 2026-12-18);
 * a second press moves on. What to flash: null (move on), "section" (the section's own box), "home" (the whole-home box),
 * or { resident: name } (that person's box, opened).
 */
export function nextNudge(sectionItems, map) {
  if (isResidentSection(sectionItems)) {
    for (const name of residentNames(sectionItems, map)) if (residentState(sectionItems, map, name).started) return { resident: name };
    const h = homeState(sectionItems, map);
    if (h.started) return "home";
    return null;
  }
  const answered = (sectionItems || []).filter((it) => itemDone(it, map)).length;
  return answered > 0 && answered < (sectionItems || []).length ? "section" : null;
}

/** The labels on the tick sheet for a resident or whole-home item (the database's own status values). */
export const TICK_CHOICES = [
  { status: "needs_attention", label: "Needs attention" },
  { status: "not_met", label: "Not met" },
  { status: "na", label: "N/A" },
];
export const TICK_TAG = { needs_attention: "Needs attention", not_met: "Not met", na: "N/A" };

/** First name for "Notes about ...". */
export const firstName = (name) => String(name || "").trim().split(/\s+/)[0] || "this resident";
