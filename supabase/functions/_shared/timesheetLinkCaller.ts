// Who may call issue-timesheet-links (security audit 2026-12-12, finding E1). Pure - unit-tested in
// __tests__/timesheetLinkCaller.test.ts; index.ts wires the real clients in.
//
// The function runs on the service role with verify_jwt off (the hourly cron sends no Authorization header). Its
// signed-in path used to stop at "is this a real user?", so ANY active login - a caregiver, an overseer, a placement
// agent - could mint timesheet links for up to ten named shifts, and with `reissue_rejected` get the portal TOKEN for a
// rejected shift back in the HTTP response (a bearer capability to sign that timesheet). `timesheet_link` itself is
// already restricted to public.can_manage_timesheet_links() by RLS (migration 20261007045908), so the function was a
// way around the table's own rule. It now asks the same predicate, with the CALLER's token, and fails closed.

import { timingSafeEqual } from "./diagToken.ts";

/** The scheduled run: a non-empty configured secret and an exact, constant-time match. Unset or empty = no cron path. */
export function cronTokenOk(provided: unknown, configured: string | null | undefined): boolean {
  if (!configured) return false;
  if (typeof provided !== "string" || provided.length === 0) return false;
  return timingSafeEqual(provided, configured);
}

/** The answer of `userClient.rpc("can_manage_timesheet_links")`: only a clean `true` passes; an error or null is "no". */
export function linkManagerAllowed(res: { data: unknown; error: unknown } | null | undefined): boolean {
  if (!res || res.error) return false;
  return res.data === true;
}
