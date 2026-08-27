// Shared resident-name resolution.
//
// Screens that render rows keyed by resident_id (bed-lease payout obligations,
// ledgers, alerts) routinely reference residents who are NOT in the screen's
// scoped resident list:
//   - a DISCHARGED resident still carries unpaid payout months (the roster query
//     filters terminal statuses out), and
//   - a CROSS-HOME resident's obligation sits at one facility while their
//     `assigned_facility_id` points at another (the per-home query misses them).
// Resolving names off that scoped list alone renders a raw id like
// "Resident e0f325f4" — exactly the rows staff most need to read.
//
// The fix is a resolver over one or more name maps, so a page can layer a broad
// source (every resident referenced by the rows it renders) over its narrow one,
// and a readable label when a name genuinely cannot be found.

/** "First Last", trimmed. Empty string when neither part is present. */
export function residentFullName(resident) {
  return `${resident?.first_name || ""} ${resident?.last_name || ""}`.trim();
}

/**
 * Label for a resident id with no name anywhere in the loaded sources — a
 * deleted row, or a source that hasn't loaded yet. Readable, and still carries a
 * short id so two unknown rows can be told apart when working a payout list.
 */
export function unknownResidentLabel(residentId) {
  if (!residentId) return "—";
  return `Unknown resident (${String(residentId).slice(0, 8)})`;
}

/**
 * Build { resident_id → "First Last" } from one or more resident lists. Earlier
 * lists win, and a blank name never displaces a real one from a later list.
 *
 * @param {...Array} lists resident rows (nullish lists are skipped)
 * @returns {Object<string, string>}
 */
export function buildResidentNameMap(...lists) {
  const map = {};
  for (const list of lists) {
    for (const r of list || []) {
      if (!r?.id) continue;
      const name = residentFullName(r);
      if (name && !map[r.id]) map[r.id] = name;
    }
  }
  return map;
}

/**
 * Resolver over the given name maps, checked in order: the first map holding a
 * name for the id wins. Falls back to unknownResidentLabel — never a raw uuid.
 *
 * @param {...Object<string,string>} maps built by buildResidentNameMap
 * @returns {(residentId:string)=>string}
 */
export function makeResidentNameResolver(...maps) {
  return (residentId) => {
    if (!residentId) return "—";
    for (const m of maps) {
      const name = m?.[residentId];
      if (name) return name;
    }
    return unknownResidentLabel(residentId);
  };
}
