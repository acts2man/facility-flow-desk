import { laDateOf } from "@/lib/dateLA";

// Resolve a user's email → display name from the User (user_profile) list.
//
// Fetch the users with a BARE `base44.entities.User.list()` (no sort argument):
// user_profile does not support the "-created_date" ordering — the sorted
// variant rejects, which would leave the list empty and every lookup falling
// back to the raw email.
//
// user_profile has no `full_name` column; the adapter's mapRead spreads the raw
// row, so `display_name` / `first_name` / `last_name` are all present here.
// `display_name` is NULL for some users, so a non-blank check is required.
// The map is keyed on a lowercased/trimmed email on both build and lookup.
//
// Returns a resolver (email) => display name, falling back to the raw email
// when unmatched and to "—" when the email is empty.
export function buildUserNameByEmail(users = []) {
  const m = {};
  for (const u of users) {
    const key = (u.email || "").trim().toLowerCase();
    if (!key) continue;
    const display = (u.display_name || "").trim();
    const name = display || `${u.first_name || ""} ${u.last_name || ""}`.trim();
    m[key] = name || u.email;
  }
  return (email) => {
    const key = (email || "").trim().toLowerCase();
    if (!key) return "—";
    return m[key] || email;
  };
}

// Resolve a user's ID → display name from the User (user_profile) list.
//
// Same map as buildUserNameByEmail above, keyed on `id` instead. Attribution
// columns (created_by / updated_by) store auth.uid(), and user_profile.id IS
// the auth.users id, so the stored uuid is directly a key here.
//
// Returns a resolver (id) => display name, or null when the id is empty or
// unmatched — callers render nothing rather than a raw uuid, since a bare uuid
// is worse than no attribution line at all.
export function buildUserNameById(users = []) {
  const m = {};
  for (const u of users) {
    if (!u.id) continue;
    const display = (u.display_name || "").trim();
    m[u.id] = display || `${u.first_name || ""} ${u.last_name || ""}`.trim() || u.email || null;
  }
  return (id) => (id ? m[id] || null : null);
}

/**
 * "Recorded by <name> on <date>" for a row carrying attribution columns.
 *
 * Returns null when there is nothing worth showing — no actor resolved AND no
 * timestamp — so the caller can omit the line entirely. A background job writes
 * a NULL actor, which reads as "Recorded <date>" rather than claiming a person.
 *
 * The date is the PACIFIC calendar day the write happened on (laDateOf), not a
 * UTC slice of the timestamp — a payout recorded at 5pm PT belongs to that day,
 * not to tomorrow. See CLAUDE.md §3 rule 10.
 *
 * @param {{actorId?: string|null, at?: string|null, nameFor: (id: string) => string|null}} opts
 * @returns {string|null}
 */
export function recordedByLabel({ actorId, at, nameFor } = {}) {
  const name = typeof nameFor === "function" ? nameFor(actorId) : null;
  const day = at ? laDateOf(at) : null;
  if (!name && !day) return null;
  if (!name) return `Recorded ${day}`;
  if (!day) return `Recorded by ${name}`;
  return `Recorded by ${name} on ${day}`;
}
