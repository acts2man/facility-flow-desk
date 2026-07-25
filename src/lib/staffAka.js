// AKA (also-known-as) helpers for staff.
//
// `staff.aka_names` is a Postgres TEXT[] populated on every staff record. Two
// people can share a last name AND be paid different rates at different homes
// (e.g. "Donnovan Williams" Sr vs "Donovan Williams" Jr), so the aliases are the
// only thing that keeps them apart on screen. Mixing them up is a payroll error.
//
// These helpers are the single source of truth for reading that column, picking
// a concise disambiguating alias, and matching a search query against it. They
// accept both the raw staff record shape (`aka_names`, `last_name`) and the
// scheduling view-model shape (`aka`, `last`) so every caller can share them.

/** Normalize a staff record's aliases into a clean, de-duped string array. */
export function akaList(staff) {
  const raw = staff?.aka_names ?? staff?.aka;
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const a of raw) {
    const v = String(a ?? "").trim();
    if (v && !seen.has(v.toLowerCase())) {
      seen.add(v.toLowerCase());
      out.push(v);
    }
  }
  return out;
}

/**
 * The single most concise alias to tell this person apart in a list — the
 * shortest alias reads as the tightest tag ("Sr", "Jr", "Dillion"). Returns
 * null when the person has no aliases on file.
 */
export function distinguishingAka(staff) {
  const list = akaList(staff);
  if (list.length === 0) return null;
  return list.reduce((a, b) => (b.length < a.length ? b : a));
}

/** Case/whitespace-insensitive last-name key used for collision detection. */
function lastNameKey(staff) {
  return String(staff?.last_name ?? staff?.last ?? "").trim().toLowerCase();
}

// An undefined status means the caller didn't select it — treat as active.
const isActive = (s) => (s?.status ? s.status === "active" : true);

/**
 * Build a disambiguator over a staff list. Returns a function that yields a
 * concise distinguishing alias for a staff record ONLY when two or more ACTIVE
 * staff share that last name — otherwise null. This is what prevents two people
 * with the same last name from being confused in a directory row or picker.
 */
export function buildAkaDisambiguator(staffList = []) {
  const counts = {};
  for (const s of staffList) {
    if (!isActive(s)) continue;
    const key = lastNameKey(s);
    if (!key) continue;
    counts[key] = (counts[key] || 0) + 1;
  }
  return (staff) => {
    const key = lastNameKey(staff);
    if (!key || (counts[key] || 0) < 2) return null;
    return distinguishingAka(staff);
  };
}

/**
 * Does this staff record match a free-text query on first/last/full name OR any
 * alias? Typing "Snr", "Jr", or "Dillion" must find the right person. Empty
 * query matches everything.
 */
export function staffMatchesQuery(staff, query) {
  const q = String(query ?? "").trim().toLowerCase();
  if (!q) return true;
  const parts = [
    staff?.first_name,
    staff?.last_name,
    `${staff?.first_name ?? ""} ${staff?.last_name ?? ""}`,
    staff?.full_name,
    staff?.name, // scheduling view-model shape
    ...akaList(staff),
  ];
  return parts.filter(Boolean).join(" ").toLowerCase().includes(q);
}
