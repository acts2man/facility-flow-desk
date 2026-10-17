// Who may call render-timesheet-pdf. Pure — unit-tested in
// __tests__/timesheetPdfAccess.test.ts; index.ts wires the real clients in.
//
// Before this gate the function ran every request on the service role with
// verify_jwt off, so the public anon key alone produced any caregiver's
// pay-period sheet, rates and totals included.
//
//   no Bearer token, or a token that is not a signed-in user  → 401
//   the service-role key                                       → allowed (server callers)
//   'period' (prints pay rates)  → can_run_payout(), run with the CALLER's token → else 403
//   'daily'  (no money)          → the timecard is read with the CALLER's token, so
//                                  the table's own permissions decide → else 404
//
// Every check fails closed: a lookup error counts as "no".

import { extractBearer } from "./triageAccess.ts";
import { timingSafeEqual } from "./diagToken.ts";

export type Refusal = { ok: false; status: 400 | 401 | 403 | 404; error: string };

export type Caller =
  | { ok: true; kind: "service"; token: string }
  | { ok: true; kind: "user"; token: string; userId: string };

/**
 * Step 1: who is calling. `getUser` must verify the token with the auth
 * server (supabase.auth.getUser) and resolve to null on any failure — the
 * anon key, an expired session and a forged token all land here.
 */
export async function identifyCaller(args: {
  authHeader: string | null | undefined;
  serviceKey: string | null | undefined;
  getUser: (token: string) => Promise<{ id: string } | null>;
}): Promise<Caller | Refusal> {
  const token = extractBearer(args.authHeader);
  if (!token) return { ok: false, status: 401, error: "unauthorized" };
  if (args.serviceKey && timingSafeEqual(token, args.serviceKey)) {
    return { ok: true, kind: "service", token };
  }
  let user: { id: string } | null = null;
  try { user = await args.getUser(token); } catch { user = null; }
  if (!user?.id) return { ok: false, status: 401, error: "unauthorized" };
  return { ok: true, kind: "user", token, userId: user.id };
}

/**
 * Step 2: may this caller have this PDF. For a signed-in user, both callbacks
 * must run with that user's own token (never the service role). For 'daily'
 * the timecard row the caller could read is handed back, so the renderer uses
 * exactly that row.
 */
export async function authorizeRender<T = Record<string, unknown>>(args: {
  caller: Caller;
  type: unknown;
  timecardId?: unknown;
  canRunPayout: () => Promise<boolean>;
  readTimecard: (id: string) => Promise<T | null>;
}): Promise<{ ok: true; timecard?: T } | Refusal> {
  const { caller, type } = args;
  if (type !== "daily" && type !== "period") return { ok: false, status: 400, error: "unknown_type" };
  if (caller.kind === "service") return { ok: true };

  if (type === "period") {
    let allowed = false;
    try { allowed = (await args.canRunPayout()) === true; } catch { allowed = false; }
    return allowed ? { ok: true } : { ok: false, status: 403, error: "forbidden" };
  }

  const id = typeof args.timecardId === "string" ? args.timecardId : "";
  if (!id) return { ok: false, status: 400, error: "missing_params" };
  let tc: T | null = null;
  try { tc = await args.readTimecard(id); } catch { tc = null; }
  // Same answer whether the row is missing or hidden from this caller.
  return tc ? { ok: true, timecard: tc } : { ok: false, status: 404, error: "timecard_not_found" };
}
