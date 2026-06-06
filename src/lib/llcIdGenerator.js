// Shared util for generating canonical LLC.llc_id values (e.g. "LLC-0001").
//
// Used by:
//   - src/pages/LLCList.jsx (auto-assign on create)
//   - src/components/llc/LLCEditDialog.jsx ("Suggest" button on Mode A fill-in)
//
// Pattern: LLC-NNNN where N is a zero-padded sequential. Sequence is computed
// as max(existing numeric suffixes) + 1. Existing LLCs with null or non-matching
// llc_id are skipped in the max calculation so they don't influence the sequence.
//
// Race condition: simultaneous creates could produce the same code. Acceptable
// for a single-admin workflow; revisit if we ever support concurrent LLC creation.

const LLC_CODE_RE = /^LLC-(\d+)$/i;
const PAD = 4;

/**
 * Compute the next available LLC code given a list of existing LLC records.
 * @param {Array<{ llc_id?: string }>} existingLlcs
 * @returns {string} e.g. "LLC-0015"
 */
export function nextLlcCode(existingLlcs) {
  let maxN = 0;
  for (const l of existingLlcs || []) {
    const code = l?.llc_id;
    if (!code || typeof code !== "string") continue;
    const m = code.match(LLC_CODE_RE);
    if (m) {
      const n = parseInt(m[1], 10);
      if (Number.isFinite(n) && n > maxN) maxN = n;
    }
  }
  const next = maxN + 1;
  return `LLC-${String(next).padStart(PAD, "0")}`;
}

/**
 * Validate that a candidate llc_id matches the canonical pattern.
 * @param {string} value
 * @returns {{ ok: boolean, reason?: string }}
 */
export function validateLlcCode(value) {
  if (!value || typeof value !== "string") return { ok: false, reason: "Required." };
  if (!LLC_CODE_RE.test(value)) return { ok: false, reason: "Must match pattern LLC-NNNN (e.g. LLC-0001)." };
  return { ok: true };
}

/**
 * Check that a candidate code is unique among existing LLC records, ignoring
 * the record being edited (by entity id).
 * @param {string} candidate
 * @param {Array<{ id?: string, llc_id?: string }>} existingLlcs
 * @param {string|null} ignoreEntityId  - the entity id of the LLC being edited (null on create)
 * @returns {{ ok: boolean, reason?: string }}
 */
export function isUniqueAmongLlcs(candidate, existingLlcs, ignoreEntityId = null) {
  for (const l of existingLlcs || []) {
    if (ignoreEntityId && l.id === ignoreEntityId) continue;
    if (l.llc_id && l.llc_id.toLowerCase() === candidate.toLowerCase()) {
      return { ok: false, reason: `Already in use by another LLC (${l.name || l.id}).` };
    }
  }
  return { ok: true };
}
