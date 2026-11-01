// collectionsReminderGuards — small pure checks used by
// send-collections-reminders. No Deno globals, no remote imports, so vitest
// can test them (see __tests__/collectionsReminderGuards.test.ts).

// One plain address, the only shape send-invoices passes to Resend as a
// recipient. Deliberately loose: it rejects what Resend rejects in practice
// ("Invalid `to` field": spaces, phrases, several addresses in one field, no
// domain), not every RFC corner case. Live examples it rejects (2026-10-31):
// a phrase with spaces in place of an address, a bare name, "a@b.com, c@d.com".
const PLAIN_ADDRESS = /^[^\s@<>()[\],;:"]+@[^\s@<>()[\],;:".]+(\.[^\s@<>()[\],;:".]+)*\.[a-z]{2,}$/i;

export function isSendableEmail(addr: unknown): boolean {
  if (typeof addr !== "string") return false;
  return PLAIN_ADDRESS.test(addr.trim());
}

// Resend's validation error for a bad recipient, as recorded in
// collections_reminder_log.error by send-collections-reminders.
export function isMalformedAddressError(error: unknown): boolean {
  return typeof error === "string" && /Invalid `to` field/i.test(error);
}

// Invoice ids that already failed TODAY on a malformed address. Retrying them
// every 10 minutes cannot succeed until someone fixes the address; they are
// tried again on the next work date.
export function malformedAddressInvoiceIds(
  rows: Array<{ invoice_id: string | null; status: string | null; error: string | null }> | null | undefined,
): Set<string> {
  const out = new Set<string>();
  for (const r of rows ?? []) {
    if (r?.invoice_id && r.status === "failed" && isMalformedAddressError(r.error)) out.add(r.invoice_id);
  }
  return out;
}

// The "role" claim of a JWT, read WITHOUT verifying the signature. Only safe
// in a function deployed with verify_jwt = true, where the gateway has already
// rejected any token whose signature does not check out.
export function unverifiedJwtRole(jwt: string): string | null {
  try {
    const part = jwt.split(".")[1];
    if (!part) return null;
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
    const payload = JSON.parse(atob(b64));
    return typeof payload?.role === "string" ? payload.role : null;
  } catch (_) {
    return null;
  }
}

// No-index fallback for two overlapping collections runs that both claimed the
// same invoice. A claim yields (backs off) only to an OLDER claim: earlier
// created_at, or the same created_at and a smaller id. When both runs see both
// claims, exactly one keeps going. This narrows the double-send window when
// the unique index crl_one_claim_per_day is missing; it does not close it (a
// run that checks before the other's insert is visible still proceeds).
export function claimYieldsTo(
  mine: { id: string; created_at: string | null },
  other: { id: string; created_at: string | null },
): boolean {
  if (mine.id === other.id) return false;
  const ma = mine.created_at ? Date.parse(mine.created_at) : Number.POSITIVE_INFINITY;
  const oa = other.created_at ? Date.parse(other.created_at) : Number.POSITIVE_INFINITY;
  if (oa !== ma) return oa < ma;
  return String(other.id) < String(mine.id);
}
