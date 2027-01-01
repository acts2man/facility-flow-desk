// Show a PERSON's name wherever the CRM shows who did something.
//
// Many attribution columns store the login email (created_by, performed_by, uploaded_by, completed_by ...). The
// stored value is the traceable record and is never rewritten; only what the screen shows changes:
//   - the owner's login -> the neutral label (the owner's own name is never shown in the CRM)
//   - an email that matches a user with a name -> that name
//   - anything else (already a name, unknown address, "System") -> shown as stored
import { OWNER_ACCOUNT_EMAIL, OWNER_DISPLAY_LABEL } from "@/lib/userVisibility";

const clean = (v) => String(v ?? "").trim();

/** Map of lower-cased email -> name, from user_profile rows. The owner's row is left out on purpose. */
export function personNameMapByEmail(rows = []) {
  const map = new Map();
  for (const r of rows) {
    const email = clean(r?.email).toLowerCase();
    if (!email || email === OWNER_ACCOUNT_EMAIL) continue;
    const name = clean(r?.display_name) || `${clean(r?.first_name)} ${clean(r?.last_name)}`.trim();
    if (name) map.set(email, name);
  }
  return map;
}

/** What to show for a stored value. Empty input gives "" so callers keep their own "—" fallback. */
export function personLabel(value, nameMap) {
  const v = clean(value);
  if (!v) return "";
  if (!v.includes("@")) return v;
  const email = v.toLowerCase();
  if (email === OWNER_ACCOUNT_EMAIL) return OWNER_DISPLAY_LABEL;
  return nameMap?.get?.(email) || v;
}
