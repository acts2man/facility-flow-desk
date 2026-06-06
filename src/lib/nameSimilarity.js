/**
 * nameSimilarity — advisory "similar name already exists" matching for the
 * Staff and Vendor create forms.
 *
 * IMPORTANT — normalization is NOT forked. This module imports
 * `normalizeForMatch` from ./payeeMatch (the single source of truth, also used
 * by the payee auto-matcher). Do NOT inline or duplicate normalization here, and
 * do NOT "consolidate" this file into payeeMatch by deleting it: this is an
 * ADDITIVE edit-distance + token-relation tier that the payee auto-matcher does
 * NOT have (its "fuzzy" tier is substring/stopword containment only, which can't
 * catch transposition typos like "enriquez" ↔ "enquirez").
 *
 * Three near-miss tiers, calibrated against real fixtures (see
 * nameSimilarity.test.js):
 *   - exact       : normalized strings equal.
 *   - name_order  : identical token SET, different order (first/last swap).
 *   - added_name  : token SUBSET — the shorter name's tokens (>=2 of them) are
 *                   all contained in the longer name (added middle name).
 *   - typo        : whole-string edit-distance similarity >= NEAR_EDIT_THRESHOLD.
 *
 * Conservative on purpose (advisory, not a hard block): better to miss than to
 * cry wolf on genuinely distinct people who merely share a first OR last name.
 */
import { normalizeForMatch } from "./payeeMatch";

// Whole-string Levenshtein similarity cutoff for the typo tier. Calibrated so
// the transposition fixture ("gabriela enriquez" vs "gabriela enquirez", ~0.76)
// fires, while distinct people sharing one name token (max observed ~0.63) do
// not. See the fixture table in nameSimilarity.test.js.
export const NEAR_EDIT_THRESHOLD = 0.7;

function tokensOf(s) {
  const n = normalizeForMatch(s);
  return n ? n.split(" ") : [];
}

// Classic iterative two-row Levenshtein edit distance.
export function levenshtein(a, b) {
  a = a || "";
  b = b || "";
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = new Array(b.length + 1);
  let curr = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[b.length];
}

// Normalized edit-distance similarity in [0, 1]. 1 = identical after
// normalization, 0 = nothing in common.
export function editSimilarity(a, b) {
  const na = normalizeForMatch(a);
  const nb = normalizeForMatch(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const dist = levenshtein(na, nb);
  return 1 - dist / Math.max(na.length, nb.length);
}

/**
 * Classify the relationship between two names.
 * @returns {{ tier: "exact"|"near"|null, score: number, reason: string|null }}
 */
export function nameSimilarity(a, b) {
  const na = normalizeForMatch(a);
  const nb = normalizeForMatch(b);
  if (!na || !nb) return { tier: null, score: 0, reason: null };
  if (na === nb) return { tier: "exact", score: 1, reason: "exact" };

  const setA = new Set(tokensOf(a));
  const setB = new Set(tokensOf(b));

  // name_order: identical token set, different order (e.g. first/last swap).
  const setsEqual = setA.size === setB.size && [...setA].every(t => setB.has(t));
  if (setsEqual) return { tier: "near", score: 0.97, reason: "name_order" };

  // added_name: the smaller token set (>=2 tokens) is fully contained in the
  // larger one, and the sizes differ (e.g. an added middle name). The >=2 floor
  // is what stops two distinct people who share only ONE token (e.g.
  // "Luisa Mafi" vs "Luisa Biu", or "Barbara Williams" vs "Dillon Williams")
  // from matching.
  const [small, large] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
  if (small.size >= 2 && small.size < large.size && [...small].every(t => large.has(t))) {
    return { tier: "near", score: 0.9, reason: "added_name" };
  }

  // typo: whole-string edit-distance similarity.
  const sim = editSimilarity(a, b);
  if (sim >= NEAR_EDIT_THRESHOLD) return { tier: "near", score: sim, reason: "typo" };

  return { tier: null, score: sim, reason: null };
}

/**
 * Find existing records whose name is the same or similar to `candidate`.
 * @param {string} candidate - the name being typed into the create form.
 * @param {Array} records - existing records to match against.
 * @param {object} opts
 * @param {(r:any)=>string} opts.nameOf - extract the display name from a record.
 * @param {string} [opts.excludeId] - record id to skip (defensive; create has none).
 * @param {number} [opts.limit=3] - max matches to return.
 * @returns {Array<{record:any, name:string, tier:string, score:number, reason:string}>}
 */
export function findSimilarNames(candidate, records, { nameOf, excludeId, limit = 3 } = {}) {
  const cand = (candidate || "").trim();
  if (!cand || !normalizeForMatch(cand)) return [];
  const out = [];
  for (const r of records || []) {
    if (excludeId && r.id === excludeId) continue;
    const name = (nameOf ? nameOf(r) : r?.name) || "";
    if (!name.trim()) continue;
    const m = nameSimilarity(cand, name);
    if (m.tier) out.push({ record: r, name, tier: m.tier, score: m.score, reason: m.reason });
  }
  out.sort((x, y) => {
    if (x.tier === "exact" && y.tier !== "exact") return -1;
    if (y.tier === "exact" && x.tier !== "exact") return 1;
    return y.score - x.score;
  });
  return out.slice(0, limit);
}
