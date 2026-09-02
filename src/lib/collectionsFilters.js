/**
 * collectionsFilters — the worklist's view toggle, filters and sort, as pure
 * functions over URL-shaped state.
 *
 * ONE RULE ABOVE ALL THE OTHERS
 * A filter narrows what is DISPLAYED. It must never touch the progress bar's
 * denominator, which always counts every open item the sweep wrote for the day.
 * If filtering could shrink the denominator, an accountant could hide work by
 * filtering and the bar would read 100% with the day half done. The screen
 * therefore reports filtering separately, as "showing 12 of 54".
 *
 * The state lives in the query string so a refresh, a bookmark and a shared link
 * all reproduce the same view.
 */

import { llcDisplayName } from "@/lib/llcLabel";

export const VIEW_GROUPED = "recipient";
export const VIEW_FLAT = "flat";

export const HAS_EMAIL_ANY = "any";
export const HAS_EMAIL_YES = "yes";
export const HAS_EMAIL_NO = "no";

/** Query-string parameter names. `view` is already taken by the legacy grid. */
export const PARAM = {
  group: "group",
  sort: "sort",
  payer: "payer",
  llc: "llc",
  track: "track",
  min: "min",
  max: "max",
  q: "q",
  email: "email",
};

export const EMPTY_FILTERS = {
  payers: [],
  llcs: [],
  tracks: [],
  min: "",
  max: "",
  resident: "",
  hasEmail: HAS_EMAIL_ANY,
};

// Multi-select values travel as REPEATED parameters (?payer=A&payer=B) rather
// than one delimited string. A payer alias or LLC display name can legitimately
// contain a comma — "Diana Garcia (Sole Proprietor)" is one of today's — and any
// single-character delimiter is a bug waiting for the name that contains it.

/** Read the view/filter/sort state out of a URLSearchParams. */
export function readViewState(searchParams, defaultSort) {
  const get = (k) => searchParams.get(k) || "";
  const getAll = (k) => (searchParams.getAll(k) || []).map((v) => v.trim()).filter(Boolean);
  const group = get(PARAM.group);
  const email = get(PARAM.email);
  return {
    view: group === VIEW_FLAT ? VIEW_FLAT : VIEW_GROUPED,
    sort: get(PARAM.sort) || defaultSort,
    filters: {
      payers: getAll(PARAM.payer),
      llcs: getAll(PARAM.llc),
      tracks: getAll(PARAM.track),
      min: get(PARAM.min),
      max: get(PARAM.max),
      resident: get(PARAM.q),
      hasEmail: [HAS_EMAIL_YES, HAS_EMAIL_NO].includes(email) ? email : HAS_EMAIL_ANY,
    },
  };
}

/**
 * Apply the view state onto a URLSearchParams, deleting anything at its
 * default so a plain worklist URL stays clean.
 */
export function writeViewState(searchParams, { view, sort, filters }, defaultSort) {
  const next = new URLSearchParams(searchParams);
  const set = (key, value) => {
    if (value === undefined || value === null || value === "") next.delete(key);
    else next.set(key, value);
  };
  const setAll = (key, values) => {
    next.delete(key);
    for (const v of values || []) if (v) next.append(key, v);
  };
  set(PARAM.group, view === VIEW_FLAT ? VIEW_FLAT : "");
  set(PARAM.sort, sort && sort !== defaultSort ? sort : "");
  setAll(PARAM.payer, filters.payers);
  setAll(PARAM.llc, filters.llcs);
  setAll(PARAM.track, filters.tracks);
  set(PARAM.min, filters.min);
  set(PARAM.max, filters.max);
  set(PARAM.q, filters.resident);
  set(PARAM.email, filters.hasEmail === HAS_EMAIL_ANY ? "" : filters.hasEmail);
  return next;
}

export function hasActiveFilters(filters = EMPTY_FILTERS) {
  return (
    filters.payers.length > 0 ||
    filters.llcs.length > 0 ||
    filters.tracks.length > 0 ||
    !!filters.min ||
    !!filters.max ||
    !!String(filters.resident || "").trim() ||
    filters.hasEmail !== HAS_EMAIL_ANY
  );
}

/**
 * Active filters as removable chips.
 * @returns {Array<{ id, label, field, value }>} `field`/`value` say what to drop.
 */
export function filterChips(filters = EMPTY_FILTERS) {
  const chips = [];
  for (const p of filters.payers) chips.push({ id: `payer:${p}`, label: `Payer: ${p}`, field: "payers", value: p });
  for (const l of filters.llcs) chips.push({ id: `llc:${l}`, label: `LLC: ${l}`, field: "llcs", value: l });
  for (const t of filters.tracks) chips.push({ id: `track:${t}`, label: `Track: ${t}`, field: "tracks", value: t });
  if (filters.min) chips.push({ id: "min", label: `Min $${filters.min}`, field: "min" });
  if (filters.max) chips.push({ id: "max", label: `Max $${filters.max}`, field: "max" });
  if (String(filters.resident || "").trim()) {
    chips.push({ id: "q", label: `Resident: "${filters.resident.trim()}"`, field: "resident" });
  }
  if (filters.hasEmail === HAS_EMAIL_YES) {
    chips.push({ id: "email", label: "Has billing email", field: "hasEmail" });
  }
  if (filters.hasEmail === HAS_EMAIL_NO) {
    chips.push({ id: "email", label: "No billing email", field: "hasEmail" });
  }
  return chips;
}

/** Drop one chip from a filter set. */
export function removeFilter(filters, field, value) {
  const next = { ...filters };
  if (field === "payers" || field === "llcs" || field === "tracks") {
    next[field] = filters[field].filter((v) => v !== value);
  } else if (field === "hasEmail") {
    next.hasEmail = HAS_EMAIL_ANY;
  } else {
    next[field] = "";
  }
  return next;
}

// ── Option lists ────────────────────────────────────────────────────────────

const opt = (v) => ({ value: v, label: v });

/**
 * The values actually present in today's work, so a filter can never offer a
 * choice that matches nothing.
 */
export function filterOptions({ groups = [], items = [], llcByCode = {} } = {}) {
  const payers = new Set();
  const llcs = new Set();
  const tracks = new Set();

  for (const g of groups) {
    for (const p of g.payerNames || []) payers.add(p);
    for (const l of g.llcNames || []) llcs.add(l);
    for (const t of g.trackLabels || []) tracks.add(t);
  }
  // Ungrouped work (batch actions, invoice-only rows) is filterable too.
  for (const i of items) {
    if (i.payerName) payers.add(i.payerName);
    if (i.llcId) llcs.add(llcDisplayName(i.llcId, llcByCode));
    if (i.trackLabel) tracks.add(i.trackLabel);
  }

  const sorted = (s) => Array.from(s).sort((a, b) => a.localeCompare(b)).map(opt);
  return { payers: sorted(payers), llcs: sorted(llcs), tracks: sorted(tracks) };
}

// ── Predicates ──────────────────────────────────────────────────────────────

const anyIn = (selected, values) =>
  selected.length === 0 || (values || []).some((v) => selected.includes(v));

function amountInRange(amount, min, max) {
  const n = Number(amount) || 0;
  if (min !== "" && min !== null && min !== undefined) {
    const lo = Number(min);
    if (Number.isFinite(lo) && n < lo) return false;
  }
  if (max !== "" && max !== null && max !== undefined) {
    const hi = Number(max);
    if (Number.isFinite(hi) && n > hi) return false;
  }
  return true;
}

const matchesName = (needle, names) => {
  const q = String(needle || "").trim().toLowerCase();
  if (!q) return true;
  return (names || []).some((n) => String(n || "").toLowerCase().includes(q));
};

/** Does a recipient group survive the filters? Resident text matches ANY member. */
export function groupMatchesFilters(group, filters = EMPTY_FILTERS) {
  if (!anyIn(filters.payers, group.payerNames)) return false;
  if (!anyIn(filters.llcs, group.llcNames)) return false;
  if (!anyIn(filters.tracks, group.trackLabels)) return false;
  if (!amountInRange(group.totalAmount, filters.min, filters.max)) return false;
  if (!matchesName(filters.resident, group.residentNames)) return false;
  if (filters.hasEmail === HAS_EMAIL_YES && !group.hasEmail) return false;
  if (filters.hasEmail === HAS_EMAIL_NO && group.hasEmail) return false;
  return true;
}

/**
 * Does a single worklist item survive the filters?
 *
 * `hasEmail` is a property of the RECIPIENT, so it is read from the item's
 * group. An item the RPC grouped nowhere — a batch action, or a hand-delivered
 * invoice with no open case — has no recipient to speak of, so an explicit
 * yes/no email filter excludes it rather than guessing. The filter bar says so.
 */
export function itemMatchesFilters(item, filters = EMPTY_FILTERS, ctx = {}) {
  const { llcByCode = {}, groupByItemId = {} } = ctx;
  if (!anyIn(filters.payers, [item.payerName])) return false;
  if (!anyIn(filters.llcs, [item.llcId ? llcDisplayName(item.llcId, llcByCode) : null])) return false;
  if (!anyIn(filters.tracks, [item.trackLabel])) return false;
  if (!amountInRange(item.amount, filters.min, filters.max)) return false;
  if (!matchesName(filters.resident, [item.residentName])) return false;
  if (filters.hasEmail !== HAS_EMAIL_ANY) {
    const group = groupByItemId[item.id];
    if (!group) return false;
    if (filters.hasEmail === HAS_EMAIL_YES && !group.hasEmail) return false;
    if (filters.hasEmail === HAS_EMAIL_NO && group.hasEmail) return false;
  }
  return true;
}

/** Filter each section of a grouped-by-section map, keeping the shape. */
export function filterSections(sections = {}, filters = EMPTY_FILTERS, ctx = {}) {
  const out = {};
  for (const [key, list] of Object.entries(sections)) {
    out[key] = (list || []).filter((i) => itemMatchesFilters(i, filters, ctx));
  }
  return out;
}
