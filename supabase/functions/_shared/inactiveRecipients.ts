// Internal staff mail must not reach a login that has been turned off (profile inactive or Auth login banned).
// Used by crm-send-messages for internal sends only (bypass_sandbox or internal_notification), never for invoices.
// Lookup is public.inactive_login_emails(); on a lookup error the send is NOT blocked (fail open, logged by the caller).

export const splitAddrs = (s?: unknown): string[] =>
  s ? String(s).split(/[,;]/).map((x) => x.trim()).filter(Boolean) : [];

export const isInternalSend = (p: Record<string, unknown>): boolean =>
  p?.bypass_sandbox === true || p?.internal_notification === true;

export function applyInactiveFilter(
  p: { to_email?: unknown; cc?: unknown; bcc?: unknown },
  inactive: Set<string>,
): { to: string; cc: string | undefined; bcc: string | undefined; blocked: number; allBlocked: boolean } {
  const keep = (a: string[]) => a.filter((x) => !inactive.has(x.toLowerCase()));
  const to0 = splitAddrs(p.to_email), cc0 = splitAddrs(p.cc), bcc0 = splitAddrs(p.bcc);
  const to = keep(to0), cc = keep(cc0), bcc = keep(bcc0);
  const blocked = to0.length - to.length + cc0.length - cc.length + bcc0.length - bcc.length;
  return {
    to: to.join(", "),
    cc: cc.length ? cc.join(", ") : undefined,
    bcc: bcc.length ? bcc.join(", ") : undefined,
    blocked,
    allBlocked: to0.length > 0 && to.length === 0,
  };
}
