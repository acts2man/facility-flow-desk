// Type-to-jump matching rules for the expense-category picker.
//
// WHY THIS FILE EXISTS: the Category dropdown on /expense-coding was a plain
// <Select> with 45 options and no keyboard search, so coding a transaction
// meant scrolling to find a code the accountant already knows by number. The
// replacement lets her type "200" or "office" and jumps the list to the match.
//
// Everything here is PURE and DISPLAY-ONLY. Nothing in this module decides,
// derives or changes what is saved: the caller still writes the same
// `expense_category.id` into `expense_category_id` exactly as before. There is
// no money arithmetic here and no entity write.
//
// The vitest environment is `node` (see vitest.config.js), so the rules live
// here as plain functions and the component imports them — that is how the
// behaviour gets covered by a test at all.

// Separator between code and name on a row: "200 - Utilities".
// Deliberately the SAME hyphen the screen has always rendered
// (`${c.code} - ${c.name}`), so this change is search-only and nothing about
// the existing rows moves visually. One constant, so it is a one-token change
// if the owner wants an en dash instead.
export const CATEGORY_LABEL_SEPARATOR = " - ";

/** Row label: "CODE - Name", or just the name when a row has no code. */
export function categoryLabel(category) {
  if (!category) return "";
  const name = String(category.name ?? "").trim();
  const code = String(category.code ?? "").trim();
  if (!code) return name;
  return `${code}${CATEGORY_LABEL_SEPARATOR}${name}`;
}

// `expense_category.code` is TEXT in Postgres (nullable), so the server's
// `order by code` is a TEXT sort — which drops the four-digit Contractor
// Welfare codes (3700/3710/3720) between "330" and "400". Sort numerically so
// the list reads 100 … 999, 3700, 3710, 3720.
//
// Blank / null codes resolve to 0 and stay first, which is what the previous
// inline comparator `(a.code || 0) - (b.code || 0)` did. A non-numeric code
// (none exist today) goes last instead of producing a NaN comparison, so the
// order is always deterministic.
export function codeSortKey(category) {
  const n = Number(String(category?.code ?? "").trim());
  return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY;
}

/** Numeric-code order, stable for equal codes. */
export function sortByCode(categories) {
  return (categories || [])
    .map((c, i) => [c, i])
    .sort((a, b) => codeSortKey(a[0]) - codeSortKey(b[0]) || a[1] - b[1])
    .map(([c]) => c);
}

// Collapse rows that repeat the same code+name, keeping the first. Carried over
// verbatim from the two inline copies this replaces (ExpenseCoding's
// AllocationRow and BulkCodeBar), so the visible list is unchanged.
export function dedupeCategories(categories) {
  const deduped = new Map();
  (categories || []).forEach((c) => {
    if (!c) return;
    const key = `${c.code}-${c.name}`.toLowerCase();
    if (!deduped.has(key)) deduped.set(key, c);
  });
  return Array.from(deduped.values());
}

/** Dedupe + numeric code order: the exact list the picker renders. */
export function prepareCategories(categories) {
  return sortByCode(dedupeCategories(categories));
}

// Match strength, best first. A code or name that STARTS with the typed text
// beats one that merely CONTAINS it; the code is tried before the name at each
// strength because the accountant types numbers far more often than words.
export const MATCH_TIER = {
  CODE_PREFIX: 0,
  NAME_PREFIX: 1,
  CODE_CONTAINS: 2,
  NAME_CONTAINS: 3,
};

/** Typed text, normalized for comparison. "" means "not searching". */
export function normalizeQuery(query) {
  return String(query ?? "").trim().toLowerCase();
}

/**
 * How well one category matches the typed text.
 *
 * Normalizes its own input (idempotent, so findJumpTarget normalizing first
 * costs nothing) — otherwise a caller passing raw keystrokes would get a
 * silent null for anything typed in capitals.
 *
 * @returns {number|null} a MATCH_TIER value, or null for no match at all.
 */
export function matchTier(category, query) {
  const q = normalizeQuery(query);
  if (!q) return null;
  const code = String(category?.code ?? "").trim().toLowerCase();
  const name = String(category?.name ?? "").trim().toLowerCase();
  if (code && code.startsWith(q)) return MATCH_TIER.CODE_PREFIX;
  if (name && name.startsWith(q)) return MATCH_TIER.NAME_PREFIX;
  if (code && code.includes(q)) return MATCH_TIER.CODE_CONTAINS;
  if (name && name.includes(q)) return MATCH_TIER.NAME_CONTAINS;
  return null;
}

/**
 * The row to jump to and highlight for the typed text.
 *
 * Best tier wins; ties go to the row that comes first in the list (i.e. the
 * lowest code), so the answer is deterministic.
 *
 * @returns {{id: string, index: number, tier: number}|null} null when nothing
 *   matches — the caller then leaves the list and the current selection ALONE
 *   and shows a "No match" hint.
 */
export function findJumpTarget(categories, query) {
  const q = normalizeQuery(query);
  if (!q) return null;
  const list = categories || [];
  let best = null;
  for (let index = 0; index < list.length; index += 1) {
    const tier = matchTier(list[index], q);
    if (tier === null) continue;
    if (best === null || tier < best.tier) {
      best = { id: list[index].id, index, tier };
      if (tier === MATCH_TIER.CODE_PREFIX) break; // nothing can beat it
    }
  }
  return best;
}

/**
 * Arrow-key movement within the FULL list (never wraps).
 * With nothing highlighted yet, Down lands on the first row and Up on the last.
 * @returns {string|null} the id to highlight.
 */
export function moveHighlight(categories, currentId, delta) {
  const list = categories || [];
  if (!list.length) return null;
  const i = list.findIndex((c) => c && c.id === currentId);
  if (i === -1) return (delta > 0 ? list[0] : list[list.length - 1]).id;
  const next = Math.min(list.length - 1, Math.max(0, i + delta));
  return list[next].id;
}
