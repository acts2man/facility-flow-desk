/**
 * Resident matching helpers for duplicate detection: a normalized match key, a lookup, grouping, and picking which
 * record of a duplicate group should be treated as the primary one.
 *
 * WHY THE NORMALIZATION MATTERS. The database decides duplicates with `public.find_possible_duplicate_people`
 * (migration 20261029132630), which normalizes a name by trimming, collapsing runs of whitespace, folding case and
 * stripping accents before comparing. A client helper that normalized differently would hand back a different verdict
 * from the guard that actually refuses the insert - so `generateResidentMatchKey` follows the same four steps. It is
 * deliberately NOT a reimplementation of that matcher: there is no scoring, no dmetaphone and no fuzzy comparison
 * here. It produces one exact key for an exact-match lookup, and the database remains the authority.
 */

/** Trim, collapse internal whitespace, fold case, strip accents - the same four steps the SQL matcher applies. */
function normalizeNamePart(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * The exact-match key for a person: `first|last|dob`, or null when any part is missing.
 *
 * A date of birth is accepted as 'YYYY-MM-DD' or as anything whose first ten characters are that (a timestamp), and is
 * reduced to the date. It is never parsed with `new Date(...)`: a bare 'YYYY-MM-DD' parses as UTC midnight, which is
 * the previous day in Pacific, and shifting a date of birth by a day is exactly how two records of one person stop
 * matching (CLAUDE.md, architecture rule 10).
 *
 * @returns {string|null}
 */
export function generateResidentMatchKey(firstName, lastName, dateOfBirth) {
  const first = normalizeNamePart(firstName);
  const last = normalizeNamePart(lastName);
  const dob = String(dateOfBirth ?? "").trim().slice(0, 10);
  if (!first || !last || !/^\d{4}-\d{2}-\d{2}$/.test(dob)) return null;
  return `${first}|${last}|${dob}`;
}

/** The resident carrying this key, or null. A blank key never matches, including a resident whose own key is blank. */
export function findResidentByMatchKey(residents, matchKey) {
  if (!matchKey || !Array.isArray(residents)) return null;
  return residents.find((r) => r && r.resident_match_key === matchKey) ?? null;
}

/**
 * Milliseconds for ordering by creation. A missing or unparseable `created_date` sorts LAST rather than becoming NaN:
 * NaN makes every comparison false, which leaves the order undefined and made "the oldest record" unreliable.
 */
function createdMs(resident) {
  const raw = resident?.created_date;
  if (!raw) return Number.POSITIVE_INFINITY;
  const ms = raw instanceof Date ? raw.getTime() : new Date(raw).getTime();
  return Number.isNaN(ms) ? Number.POSITIVE_INFINITY : ms;
}

/** Oldest first, with a stable tie-break on id so two records created in the same millisecond keep a fixed order. */
const byOldest = (a, b) => createdMs(a) - createdMs(b) || String(a?.id ?? "").localeCompare(String(b?.id ?? ""));

/**
 * Groups of residents sharing a `resident_match_key`, each group ordered oldest first.
 *
 * The input array and its order are left alone: `Array.prototype.sort` sorts IN PLACE, so the previous version
 * reordered the caller's own list as a side effect of looking for duplicates.
 *
 * @returns {{matchKey: string, residents: object[]}[]}
 */
export function detectDuplicates(residents) {
  if (!Array.isArray(residents)) return [];
  const groups = new Map();
  for (const resident of residents) {
    const key = resident?.resident_match_key;
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(resident);
  }
  return [...groups.entries()]
    .filter(([, group]) => group.length > 1)
    .map(([matchKey, group]) => ({ matchKey, residents: [...group].sort(byOldest) }));
}

/**
 * Which record of a duplicate group to keep as the primary one: the oldest by `created_date`.
 *
 * Returns null for an empty or malformed group instead of throwing - the previous version read `.residents` straight
 * off its argument and sorted it, so a missing group threw and a real group was reordered in place.
 *
 * NOTE: this is the "oldest record" rule only. The commented-out intent of preferring a resident with an active
 * assignment, or with the most billing profiles, is NOT implemented here, because both need data this function is
 * never given; a caller that has it should decide for itself rather than trust this as a full precedence rule.
 *
 * @returns {object|null}
 */
export function selectPrimaryResident(duplicateGroup) {
  const residents = duplicateGroup?.residents;
  if (!Array.isArray(residents) || residents.length === 0) return null;
  return [...residents].sort(byOldest)[0] ?? null;
}
