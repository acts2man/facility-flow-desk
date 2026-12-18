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

/**
 * Forms (Stage 4, owner decision 2026-12-18): one item per form. "F01-..." = a resident's file (rows = the home's residents),
 * "F02-..." = a caregiver's file (rows = the caregivers being checked: who is on shift today plus 2 picked at random).
 */
const codeOf = (item) => String(item?.code || "");
export const isFormItem = (item) => /^F0[12]-/.test(codeOf(item));
export const isCaregiverFileItem = (item) => isPerPerson(item) && codeOf(item).startsWith("F02-");

/** A per-person item whose rows are the home's residents. */
export const isResidentItem = (item) => isPerPerson(item) && !NOT_RESIDENT_ROW_CODES.includes(item?.code) && !isCaregiverFileItem(item);

/** Who a person group is: "resident" (the default) or "caregiver" (caregiver files). */
export const RESIDENT = "resident";
export const CAREGIVER = "caregiver";
export const isKindItem = (item, kind = RESIDENT) => (kind === CAREGIVER ? isCaregiverFileItem(item) : isResidentItem(item));

/** Does this section list people by name (Resident Check, Resident Care, Forms)? */
export const isResidentSection = (sectionItems) => (sectionItems || []).some((it) => isResidentItem(it) || isCaregiverFileItem(it));

/** Every person named on any item of this kind in the section, in the order first listed (removed rows left out). */
export function residentNames(sectionItems, map, kind = RESIDENT) {
  const out = [];
  const seen = new Set();
  for (const it of sectionItems || []) {
    if (!isKindItem(it, kind)) continue;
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
export function residentState(sectionItems, map, name, kind = RESIDENT) {
  const its = (sectionItems || []).filter((it) => isKindItem(it, kind));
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
export function residentNote(sectionItems, map, name, kind = RESIDENT) {
  for (const it of (sectionItems || []).filter((x) => isKindItem(x, kind))) {
    const row = findPersonRow(map, it.id, name);
    if (row?.note) return row.note;
  }
  return "";
}

/** The resident's photos: every photo on any of their rows in this section, once each, in the order first seen. */
export function residentPhotos(sectionItems, map, name, kind = RESIDENT) {
  const out = [];
  for (const it of (sectionItems || []).filter((x) => isKindItem(x, kind))) {
    for (const p of findPersonRow(map, it.id, name)?.photo_paths || []) if (!out.includes(p)) out.push(p);
  }
  return out;
}

/** The section's items that are not per resident ("For the whole home"), and the typed-row items (F02, P21B). */
export const homeItemsOf = (sectionItems) => (sectionItems || []).filter((it) => !isPerPerson(it));
export const rowItemsOf = (sectionItems) => (sectionItems || []).filter((it) => isPerPerson(it) && !isResidentItem(it) && !isCaregiverFileItem(it));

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
    const carers = residentNames(s.items, map, CAREGIVER).length;
    const resident = isResidentSection(s.items);
    const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    const count = !resident ? plural(s.items.length, "question", "questions")
      : carers ? `${plural(people, "resident", "residents")} · ${plural(carers, "caregiver", "caregivers")}` : plural(people, "resident", "residents");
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
    for (const kind of [RESIDENT, CAREGIVER]) {
      for (const name of residentNames(sectionItems, map, kind)) if (residentState(sectionItems, map, name, kind).started) return { resident: name, kind };
    }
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

/**
 * The choices on the tick sheet for a form (owner rule 2026-12-18): Missing and Out of date are saved as Not met, Worn
 * (bent, torn, smudged) as Needs attention, each with form_issue saying which; N/A carries no form_issue. The database keeps
 * form_issue only on a form answered Needs attention or Not met (migration 20261218160500).
 */
export const FORM_CHOICES = [
  { key: "missing", status: "not_met", form_issue: "missing", label: "Missing" },
  { key: "out_of_date", status: "not_met", form_issue: "out_of_date", label: "Out of date" },
  { key: "worn", status: "needs_attention", form_issue: "worn", label: "Worn (bent, torn, smudged)" },
  { key: "na", status: "na", form_issue: null, label: "N/A" },
];
export const FORM_ISSUE_LABEL = { missing: "Missing", out_of_date: "Out of date", worn: "Worn" };

/** Which form choice an answer shows: its form_issue, else N/A, else nothing (an older Not met with no form_issue shows as no choice). */
export function formChoiceOf(answer) {
  if (!answer?.status) return null;
  if (answer.status === "na") return "na";
  if (answer.form_issue && FORM_ISSUE_LABEL[answer.form_issue]) return answer.form_issue;
  return null;
}

/** The tag under a ticked line: the form choice on a form, else the status. */
export function tickTag(item, answer) {
  const s = answer?.status;
  if (!s || s === "met") return null;
  if (isFormItem(item) && s !== "na" && FORM_ISSUE_LABEL[answer?.form_issue]) return FORM_ISSUE_LABEL[answer.form_issue];
  return TICK_TAG[s] || null;
}

/** First name for "Notes about ...". */
export const firstName = (name) => String(name || "").trim().split(/\s+/)[0] || "this resident";

/**
 * Caregiver files: who to check (owner rule 2026-12-18): everyone on shift at this home today, plus 2 more picked at random
 * from the home's other active caregivers. The pick is seeded by the walkthrough id, so the same walkthrough always gets the
 * same 2 (a reload does not reshuffle). Names are "First L." so two people with one first name stay apart.
 * @param onShift  [{ id, first, last }]   people on today's shifts at the home
 * @param pool     [{ id, first, last }]   the home's active caregivers
 * @param seed     any string (the walkthrough id)
 */
export function caregiverFileNames(onShift, pool, seed = "", extra = 2) {
  const label = (p) => {
    const f = String(p?.first || "").trim();
    const l = String(p?.last || "").trim();
    return cleanLabel(f ? (l ? `${f} ${l[0].toUpperCase()}.` : f) : l);
  };
  const out = [];
  const seenId = new Set();
  const seenName = new Set();
  const add = (p) => {
    const n = label(p);
    if (!n || (p?.id && seenId.has(p.id)) || seenName.has(normLabel(n))) return false;
    if (p?.id) seenId.add(p.id);
    seenName.add(normLabel(n));
    out.push(n);
    return true;
  };
  for (const p of onShift || []) add(p);
  // Seeded shuffle (mulberry32 over a string hash): stable for one walkthrough, different between walkthroughs.
  let h = 1779033703;
  for (const ch of String(seed)) h = Math.imul(h ^ ch.charCodeAt(0), 3432918353), h = (h << 13) | (h >>> 19);
  const rand = () => { h = (h + 0x6d2b79f5) | 0; let t = Math.imul(h ^ (h >>> 15), 1 | h); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const rest = [...(pool || [])].filter((p) => !(p?.id && seenId.has(p.id))).sort((a, b) => String(a?.id).localeCompare(String(b?.id)));
  for (let i = rest.length - 1; i > 0; i -= 1) { const j = Math.floor(rand() * (i + 1)); [rest[i], rest[j]] = [rest[j], rest[i]]; }
  let picked = 0;
  for (const p of rest) { if (picked >= extra) break; if (add(p)) picked += 1; }
  return out;
}
