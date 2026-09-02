/**
 * Display labels for an LLC.
 *
 * An LLC code ("LLC-0007") is a database key, not a name. Nobody in the
 * business calls an entity by its code, so a screen that renders one bare —
 * "LLC-0011 · 9 cases · $71,204" — asks the reader to translate before they can
 * act. Always resolve the code to the entity's name.
 *
 * Two forms:
 *   llcDisplayName  → "Golden Heritage Senior Care"          (compact, in prose)
 *   llcDisplayLabel → "Golden Heritage Senior Care (LLC-0011)" (with the key)
 *
 * When the code cannot be resolved (an LLC row the reader's RLS scope hides, or
 * a code with no row), both fall back to the code itself — an unresolved key is
 * still better than an empty cell, and it is the only case where a bare code is
 * acceptable.
 */

/** Just the name: "Golden Heritage Senior Care". */
export function llcDisplayName(code, llcByCode = {}) {
  const key = String(code || "").trim();
  if (!key) return "No LLC";
  const name = String(llcByCode[key]?.name || "").trim();
  return name || key;
}

/** Name plus key: "Golden Heritage Senior Care (LLC-0011)". */
export function llcDisplayLabel(code, llcByCode = {}) {
  const key = String(code || "").trim();
  if (!key) return "No LLC";
  const name = String(llcByCode[key]?.name || "").trim();
  return name ? `${name} (${key})` : key;
}

/**
 * Facility label in the UI form the business uses — "#12 Golden Heritage III".
 * PDFs and other external documents must strip the "#NN" prefix (CLAUDE.md
 * rule 8); this helper is for on-screen use only.
 */
export function facilityDisplayLabel(facility) {
  if (!facility) return "Unassigned home";
  const name = String(facility.name || "").trim() || "Unnamed home";
  if (/^#\d+/.test(name)) return name;
  return facility.home_number ? `#${facility.home_number} ${name}` : name;
}
