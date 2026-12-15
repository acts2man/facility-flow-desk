/**
 * Administrator Certificates - sort and filter rules for the People and Sessions lists. Pure: no React, no data access.
 *
 * The rows come from buildPeopleRows() (src/lib/adminCertificates.js), which makes ONE row per PERSON. The list starts
 * from people, never from certificates, so a person with no certificate row still has a row (stage "No certificate yet").
 *
 * SORT   A header is clicked: ascending, then descending, then back to the default order (people: most urgent first;
 *        sessions: newest first). Dates and days left are compared as numbers. A blank value (no date, no everyday
 *        name, no homes) sorts LAST in both directions. Ties keep the default order.
 * FILTER Every column has one. Text boxes match anywhere in the text, ignoring case. A from / to or min / max range is
 *        inclusive, and a row with no value never matches a range that is in use.
 *
 * "Show inactive" is not a column filter: it is passed separately and "Clear filters" leaves it alone.
 */

import { laDateOf } from "@/lib/dateLA";
import {
  STAGES, NO_CERTIFICATE, SESSION_KINDS, SESSION_STATUSES, sessionKindLabel, sessionStatusLabel,
  daysBetween, sortRowsByUrgency,
} from "@/lib/adminCertificates";

// ── Sorting (shared) ──────────────────────────────────────────────────────────

/** null = default order. Otherwise { column, dir: 'asc' | 'desc' }. Clicking cycles asc -> desc -> default. */
export function nextSort(sort, column) {
  if (!sort || sort.column !== column) return { column, dir: "asc" };
  if (sort.dir === "asc") return { column, dir: "desc" };
  return null;
}

/** 'ascending' | 'descending' | 'none' for a header's aria-sort. */
export function ariaSort(sort, column) {
  if (!sort || sort.column !== column) return "none";
  return sort.dir === "asc" ? "ascending" : "descending";
}

const isBlank = (v) => v === null || v === undefined || v === "" || (typeof v === "number" && Number.isNaN(v));

/** Numbers by size, text by letter (case ignored, "Home 2" before "Home 10"). */
function compareValues(a, b) {
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), "en", { sensitivity: "base", numeric: true });
}

/**
 * Stable sort of rows that are ALREADY in their default order. `valueOf(row)` gives the column's sort value; a blank
 * value goes last whichever way the column is sorted.
 */
export function sortByColumn(rowsInDefaultOrder, sort, valueOf) {
  if (!sort) return [...rowsInDefaultOrder];
  const flip = sort.dir === "desc" ? -1 : 1;
  return rowsInDefaultOrder
    .map((row, index) => ({ row, index, value: valueOf(row) }))
    .sort((x, y) => {
      const xb = isBlank(x.value);
      const yb = isBlank(y.value);
      if (xb !== yb) return xb ? 1 : -1;
      if (!xb) {
        const c = compareValues(x.value, y.value);
        if (c !== 0) return c * flip;
      }
      return x.index - y.index;
    })
    .map((x) => x.row);
}

// ── Filtering (shared) ────────────────────────────────────────────────────────

const lower = (s) => String(s ?? "").trim().toLowerCase();
const textMatches = (haystack, needle) => !lower(needle) || lower(haystack).includes(lower(needle));

/** A typed whole number, or null when the box is blank or not a number (a box that is not a number filters nothing). */
export function parseBound(text) {
  const t = String(text ?? "").trim();
  if (t === "" || !/^-?\d+$/.test(t)) return null;
  return Number(t);
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const dateBound = (text) => (DATE_RE.test(String(text ?? "")) ? String(text) : null);

/** Inclusive range. With neither bound, everything passes. With either bound, a blank value never passes. */
function inRange(value, from, to) {
  if (from === null && to === null) return true;
  if (isBlank(value)) return false;
  if (from !== null && value < from) return false;
  if (to !== null && value > to) return false;
  return true;
}

/** How many of the filters differ from their empty value. */
export function activeFilterCount(filters, empty) {
  return Object.keys(empty).filter((k) => String(filters?.[k] ?? empty[k]) !== String(empty[k])).length;
}

// ── People ────────────────────────────────────────────────────────────────────

export const PEOPLE_COLUMNS = [
  { id: "legalName", label: "Legal name" },
  { id: "everydayName", label: "Everyday name" },
  { id: "stage", label: "Stage" },
  { id: "expires", label: "Expires" },
  { id: "daysLeft", label: "Days left" },
  { id: "homes", label: "Homes covered" },
  { id: "login", label: "CRM login" },
];

export const EMPTY_PEOPLE_FILTERS = Object.freeze({
  legalName: "", everydayName: "", stage: "all", expiresFrom: "", expiresTo: "", daysMin: "", daysMax: "", homes: "", login: "all",
});

/** Stage filter choices, in the same order the column sorts in. */
export const STAGE_FILTER_OPTIONS = [
  { value: "all", label: "All stages" },
  ...STAGES.map((s) => ({ value: s.value, label: s.label })),
  { value: NO_CERTIFICATE, label: "No certificate yet" },
];
export const LOGIN_FILTER_OPTIONS = [
  { value: "all", label: "All" },
  { value: "yes", label: "Yes" },
  { value: "no", label: "No" },
];

const STAGE_ORDER = new Map([...STAGES.map((s, i) => [s.value, i]), [NO_CERTIFICATE, STAGES.length]]);
// An expiration date as a day count, so dates compare as numbers. null when there is no (valid) date.
const dateNumber = (date) => daysBetween("1970-01-01", date);

/** The value a people row sorts by, per column. Stage sorts in the order of the stage list, not by letter. */
export function peopleSortValue(row, column) {
  switch (column) {
    case "legalName": return row.person?.legal_name || null;
    case "everydayName": return row.person?.display_name || null;
    case "stage": return STAGE_ORDER.has(row.stage) ? STAGE_ORDER.get(row.stage) : STAGE_ORDER.size;
    case "expires": return dateNumber(row.certificate?.expiration_date);
    case "daysLeft": return row.daysLeft;
    case "homes": return row.homeNames?.length ? row.homeNames.join(", ") : null;
    case "login": return row.hasLogin ? "Yes" : "No";
    default: return null;
  }
}

/** No sort chosen: most urgent first (sortRowsByUrgency). Otherwise by the chosen column, ties in urgency order. */
export function sortPeopleRows(rows, sort) {
  const urgent = sortRowsByUrgency(rows);
  return sort ? sortByColumn(urgent, sort, (r) => peopleSortValue(r, sort.column)) : urgent;
}

/** Column filters plus the "Show inactive" switch. An inactive person is hidden unless includeInactive. */
export function filterPeopleRows(rows, filters = EMPTY_PEOPLE_FILTERS, { includeInactive = false } = {}) {
  const f = { ...EMPTY_PEOPLE_FILTERS, ...filters };
  const from = dateBound(f.expiresFrom);
  const to = dateBound(f.expiresTo);
  const min = parseBound(f.daysMin);
  const max = parseBound(f.daysMax);
  return rows.filter((r) => {
    if (!includeInactive && r.person.active === false) return false;
    if (!textMatches(r.person.legal_name, f.legalName)) return false;
    if (!textMatches(r.person.display_name, f.everydayName)) return false;
    if (f.stage !== "all" && r.stage !== f.stage) return false;
    if (!inRange(r.certificate?.expiration_date || null, from, to)) return false;
    if (!inRange(r.daysLeft, min, max)) return false;
    if (!textMatches((r.homeNames || []).join(", "), f.homes)) return false;
    if (f.login === "yes" && !r.hasLogin) return false;
    if (f.login === "no" && r.hasLogin) return false;
    return true;
  });
}

/**
 * What the People tab shows. `total` is every person on the list (inactive included), `matched` is how many rows are
 * shown, and `inactiveHidden` is how many inactive people the switch is hiding right now.
 */
export function peopleView({ rows, filters, sort, includeInactive }) {
  const shown = sortPeopleRows(filterPeopleRows(rows, filters, { includeInactive }), sort);
  return {
    rows: shown,
    matched: shown.length,
    total: rows.length,
    inactiveHidden: includeInactive ? 0 : rows.filter((r) => r.person.active === false).length,
  };
}

// ── Sessions ──────────────────────────────────────────────────────────────────

export const SESSION_COLUMNS = [
  { id: "date", label: "When (Pacific)" },
  { id: "kind", label: "Kind" },
  { id: "person", label: "Person" },
  { id: "title", label: "Title / location" },
  { id: "status", label: "Status" },
];

export const EMPTY_SESSION_FILTERS = Object.freeze({ kind: "all", person: "", title: "", dateFrom: "", dateTo: "", status: "all" });

export const KIND_FILTER_OPTIONS = [{ value: "all", label: "All kinds" }, ...SESSION_KINDS];
export const STATUS_FILTER_OPTIONS = [{ value: "all", label: "All statuses" }, ...SESSION_STATUSES];

const orderOf = (list) => new Map(list.map((x, i) => [x.value, i]));
const KIND_ORDER = orderOf(SESSION_KINDS);
const STATUS_ORDER = orderOf(SESSION_STATUSES);

/** One row per session, with the texts the list shows and sorts by. `labelFor(session)` names the person. */
export function buildSessionRows(sessions, labelFor = () => "") {
  return (sessions || []).map((session) => {
    const ms = new Date(session.start_at).getTime();
    return {
      session,
      personName: labelFor(session) || "",
      kindLabel: sessionKindLabel(session.kind),
      statusLabel: sessionStatusLabel(session.status),
      titleText: [session.title, session.location].filter(Boolean).join(" · "),
      startMs: Number.isFinite(ms) ? ms : null,
      // The Pacific calendar day the session starts on, for the from / to filter.
      startDate: Number.isFinite(ms) ? laDateOf(session.start_at) : null,
    };
  });
}

export function sessionSortValue(row, column) {
  switch (column) {
    case "date": return row.startMs;
    case "kind": return KIND_ORDER.has(row.session.kind) ? KIND_ORDER.get(row.session.kind) : KIND_ORDER.size;
    case "person": return row.personName || null;
    case "title": return row.titleText || null;
    case "status": return STATUS_ORDER.has(row.session.status) ? STATUS_ORDER.get(row.session.status) : STATUS_ORDER.size;
    default: return null;
  }
}

/** No sort chosen: newest first (a session with no readable time last). Otherwise by the chosen column. */
export function sortSessionRows(rows, sort) {
  const newestFirst = sortByColumn(rows, { column: "date", dir: "desc" }, (r) => r.startMs);
  return sort ? sortByColumn(newestFirst, sort, (r) => sessionSortValue(r, sort.column)) : newestFirst;
}

export function filterSessionRows(rows, filters = EMPTY_SESSION_FILTERS) {
  const f = { ...EMPTY_SESSION_FILTERS, ...filters };
  const from = dateBound(f.dateFrom);
  const to = dateBound(f.dateTo);
  return rows.filter((r) => {
    if (f.kind !== "all" && r.session.kind !== f.kind) return false;
    if (f.status !== "all" && r.session.status !== f.status) return false;
    if (!textMatches(r.personName, f.person)) return false;
    if (!textMatches(r.titleText, f.title)) return false;
    if (!inRange(r.startDate, from, to)) return false;
    return true;
  });
}

export function sessionsView({ sessions, labelFor, filters, sort }) {
  const all = buildSessionRows(sessions, labelFor);
  const shown = sortSessionRows(filterSessionRows(all, filters), sort);
  return { rows: shown, matched: shown.length, total: all.length };
}
