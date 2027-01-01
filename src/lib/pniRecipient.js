/**
 * PNI statement recipient — the PRIVATE-PAY BILLING PROFILE email, and ONLY that
 * (Troy, 2026-10-16).
 *
 * THE RULE
 *   A PNI statement recipient comes ONLY from an ACTIVE billing profile whose
 *   payer alias canonical is private_pay or private_pay_full_private_pay
 *   (PNI_RECIPIENT_CANONICALS). It NEVER comes from a MasterCare, charity
 *   subsidy, Kaiser, ILS, CalAIM, ASC, Alta or any other payer's profile, and
 *   never falls back to one (nor to resident.responsible_party_email).
 *   Among the resident's active private-pay profiles:
 *     1. one with a valid email address beats one whose email is blank or not
 *        an address
 *     2. then primary (is_primary === true)
 *     3. then oldest (created_at), then id
 *   The email is billing_contact_email, else payer_email; blank counts as none.
 *
 * Client twin of public.pni_recipient_email / public.pni_has_private_pay_profile
 * (supabase/migrations/20261016224754_pni_recipient_email_from_billing_profile.sql),
 * which feed get_pni_outstanding.recipient_email / .has_private_pay_profile
 * (the PNI report, the "statements needing send" card, the pay-link popover).
 * This helper feeds the resident's PNI tab, which already has the profiles
 * loaded. src/lib/__tests__/pniRecipient.test.js pins both sides to this rule.
 *
 * What the account shows comes from pniRecipientStatus():
 *   no private-pay profile      → "Not sent — no billing profile"
 *   profile, no email           → "No email"
 *   profile, text not an email  → "Invalid email"
 *   valid address               → the address
 */
import { aliasForProfile, getCanonical } from "@/lib/payerCanonical";

/** The ONLY payer canonicals a PNI statement may be addressed from. */
export const PNI_RECIPIENT_CANONICALS = Object.freeze(["private_pay", "private_pay_full_private_pay"]);

const clean = (v) => (typeof v === "string" ? v.trim() : "");

// Same pattern as public.pni_is_valid_email (case-insensitive).
const EMAIL_RE = /^[A-Z0-9._%+'-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;

export function isValidEmail(value) {
  return EMAIL_RE.test(clean(value));
}

/** "ok" | "missing" | "invalid" for a bare address. */
export function emailState(value) {
  if (!clean(value)) return "missing";
  return isValidEmail(value) ? "ok" : "invalid";
}

/** billing_contact_email, else payer_email; null when both are blank. */
export function profileEmail(profile) {
  return clean(profile?.billing_contact_email) || clean(profile?.payer_email) || null;
}

/** Is this an active private-pay profile (the only kind a PNI statement may use)? */
export function isPniRecipientProfile(profile, aliases) {
  if (!profile || profile.status !== "active") return false;
  return PNI_RECIPIENT_CANONICALS.includes(getCanonical(aliasForProfile(profile, aliases)));
}

function compareCreated(a, b) {
  const ca = a?.created_at || null;
  const cb = b?.created_at || null;
  if (ca === cb) return 0;
  if (ca === null) return 1; // Postgres sorts NULL last ascending
  if (cb === null) return -1;
  const da = Date.parse(ca);
  const db = Date.parse(cb);
  if (Number.isFinite(da) && Number.isFinite(db) && da !== db) return da - db;
  // Same millisecond (Postgres keeps microseconds) or unparseable: the ISO
  // strings Supabase returns are all UTC and the same shape, so they sort.
  return String(ca).localeCompare(String(cb));
}

function compareProfiles(a, b) {
  const va = isValidEmail(profileEmail(a)) ? 0 : 1;
  const vb = isValidEmail(profileEmail(b)) ? 0 : 1;
  if (va !== vb) return va - vb;
  const pa = a?.is_primary === true ? 0 : 1;
  const pb = b?.is_primary === true ? 0 : 1;
  if (pa !== pb) return pa - pb;
  const byCreated = compareCreated(a, b);
  if (byCreated !== 0) return byCreated;
  const ia = String(a?.id ?? "");
  const ib = String(b?.id ?? "");
  return ia < ib ? -1 : ia > ib ? 1 : 0;
}

/** The one active private-pay profile a PNI statement goes to, or null. */
export function pickPniRecipientProfile(profiles, aliases) {
  if (!Array.isArray(profiles)) return null;
  const candidates = profiles.filter((p) => isPniRecipientProfile(p, aliases));
  if (!candidates.length) return null;
  return [...candidates].sort(compareProfiles)[0];
}

/** { profile, hasProfile, email, name } for the resident's PNI statements. */
export function resolvePniRecipient(profiles, aliases) {
  const profile = pickPniRecipientProfile(profiles, aliases);
  return {
    profile,
    hasProfile: !!profile,
    email: profileEmail(profile),
    name: clean(profile?.billing_contact_name) || clean(profile?.payer_name) || null,
  };
}

/**
 * What to show for a recipient.
 * @param {{ hasProfile?: boolean, email?: string|null }} r
 *   hasProfile undefined is read as true (an older report row without the
 *   column must not be mislabelled "no billing profile").
 * @returns {{ state: "no_profile"|"missing"|"invalid"|"ok", label: string, email: string|null }}
 */
export function pniRecipientStatus(r) {
  const email = clean(r?.email) || null;
  if (r?.hasProfile === false) return { state: "no_profile", label: "Not sent — no billing profile", email: null };
  const state = emailState(email);
  if (state === "missing") return { state, label: "No email", email: null };
  if (state === "invalid") return { state, label: "Invalid email", email };
  return { state, label: email, email };
}

/** Same, for a get_pni_outstanding row. */
export function pniRowRecipientStatus(row) {
  return pniRecipientStatus({ hasProfile: row?.has_private_pay_profile, email: row?.recipient_email });
}
