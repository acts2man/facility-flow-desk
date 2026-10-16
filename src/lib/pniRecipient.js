/**
 * PNI statement recipient — the BILLING PROFILE email (Troy, 2026-10-16).
 *
 * The rule (client twin of public.pni_recipient_email in
 * supabase/migrations/20261016122029_pni_recipient_email_from_billing_profile.sql):
 *   1. billing_profile.status === "active"
 *   2. its payer alias is Private Pay (full or resident's portion)
 *   3. primary first (is_primary === true), then oldest (created_at), then id
 *   4. billing_contact_email, else payer_email; blank counts as missing
 *
 * The SQL function feeds get_pni_outstanding.recipient_email (the PNI report,
 * the "statements needing send" card, the pay-link popover). This helper feeds
 * the resident's PNI tab, which already has the profiles loaded. The two must
 * name the same address; src/lib/__tests__/pniRecipient.test.js pins the order.
 *
 * Neither checks that the text is an email address. isValidEmail() does that,
 * and every "No email" / "Invalid email" badge goes through it.
 */
import { isPrivatePay, aliasForProfile } from "@/lib/payerCanonical";

const clean = (v) => (typeof v === "string" ? v.trim() : "");

// Same pattern as the Mark-as-sent check in pni_statement_mark_sent (case-insensitive).
const EMAIL_RE = /^[A-Z0-9._%+'-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;

export function isValidEmail(value) {
  return EMAIL_RE.test(clean(value));
}

/** "ok" | "missing" | "invalid" — drives the report and tab badges. */
export function emailState(value) {
  if (!clean(value)) return "missing";
  return isValidEmail(value) ? "ok" : "invalid";
}

/** billing_contact_email, else payer_email; null when both are blank. */
export function profileEmail(profile) {
  return clean(profile?.billing_contact_email) || clean(profile?.payer_email) || null;
}

function compareProfiles(a, b) {
  const pa = a?.is_primary === true ? 0 : 1;
  const pb = b?.is_primary === true ? 0 : 1;
  if (pa !== pb) return pa - pb;
  const ca = a?.created_at || null;
  const cb = b?.created_at || null;
  if (ca !== cb) {
    if (ca === null) return 1; // Postgres sorts NULL last ascending
    if (cb === null) return -1;
    const da = Date.parse(ca);
    const db = Date.parse(cb);
    if (Number.isFinite(da) && Number.isFinite(db) && da !== db) return da - db;
    // Same millisecond (Postgres keeps microseconds) or unparseable: the ISO
    // strings Supabase returns are all UTC and the same shape, so they sort.
    const byText = String(ca).localeCompare(String(cb));
    if (byText !== 0) return byText;
  }
  const ia = String(a?.id ?? "");
  const ib = String(b?.id ?? "");
  return ia < ib ? -1 : ia > ib ? 1 : 0;
}

/** The one active private-pay profile a PNI statement goes to, or null. */
export function pickPniRecipientProfile(profiles, aliases) {
  if (!Array.isArray(profiles)) return null;
  const candidates = profiles.filter(
    (p) => p && p.status === "active" && isPrivatePay(aliasForProfile(p, aliases)),
  );
  if (!candidates.length) return null;
  return [...candidates].sort(compareProfiles)[0];
}

/** { profile, email, name } for the resident's PNI statements. */
export function resolvePniRecipient(profiles, aliases) {
  const profile = pickPniRecipientProfile(profiles, aliases);
  return {
    profile,
    email: profileEmail(profile),
    name: clean(profile?.billing_contact_name) || clean(profile?.payer_name) || null,
  };
}
