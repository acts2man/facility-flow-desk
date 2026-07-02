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
