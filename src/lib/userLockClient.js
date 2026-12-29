// Client side of the leaver-lock (edge function `set-user-lock`).
//
// User Management never writes user_profile.is_active itself any more: it asks
// the function, which flips is_active AND bans / un-bans the Supabase Auth login
// and ends its sessions. The function is the only caller of the Auth admin API.
//
// SUCCESS IS CONFIRMED, NEVER ASSUMED: a lock counts only when the function says
// ok AND returns a banned_until in the future; an unlock only when it says ok and
// banned_until is null. Anything else - an error, a timeout, a malformed reply -
// is a failure, the switch stays where it was, and the person is told so.

import { supabase } from "@/lib/supabaseClient";

export const LOCK_FAILED_TEXT = "Could not lock this login. No change was made.";
export const UNLOCK_FAILED_TEXT = "Could not unlock this login. No change was made.";
export const PARTIAL_TEXT =
  "The change was only partly applied. Check the list and use Retry in the notice at the top of this page.";
// The request itself did not come back (timeout, dropped connection, unreadable
// reply): the function may still have finished, so this is NEVER "no change".
export const UNKNOWN_TEXT =
  "Could not confirm this change. It may or may not have been applied: check the list, and use Retry in the notice at the top of this page if one appears.";

const FUNCTION_NAME = "set-user-lock";

/** One call to the edge function. Never throws; transport errors become { ok:false }. */
export async function invokeSetUserLock(body, client = supabase) {
  try {
    const { data, error } = await client.functions.invoke(FUNCTION_NAME, { body });
    if (error) return { ok: false, code: "request_failed", unknown: true };
    if (!data || typeof data !== "object") return { ok: false, code: "bad_response", unknown: true };
    return data;
  } catch {
    return { ok: false, code: "request_failed", unknown: true };
  }
}

function defaultFailureText(action) {
  return action === "lock" ? LOCK_FAILED_TEXT : UNLOCK_FAILED_TEXT;
}

/** True only when the reply proves the Auth state matches what was asked for. */
export function isConfirmed(action, res, now = Date.now()) {
  if (!res || res.ok !== true) return false;
  if (action === "lock") {
    const t = Date.parse(res.banned_until ?? "");
    return res.is_active === false && Number.isFinite(t) && t > now;
  }
  return res.is_active === true && (res.banned_until === null || res.banned_until === undefined);
}

/** Replies where we do not know whether anything changed. */
function isUnknown(res) {
  return res?.unknown === true || res?.code === "unexpected" || res?.code === "request_failed" || res?.code === "bad_response";
}

/**
 * Lock or unlock one login.
 * `partial` is true whenever the page must re-read (partly applied OR unknown).
 * @returns {Promise<{ok:true, banned_until:string|null} | {ok:false, message:string, partial:boolean, unknown:boolean}>}
 */
export async function setLoginActive({ userId, active, invoke = invokeSetUserLock, now = Date.now() }) {
  const action = active ? "unlock" : "lock";
  const res = await invoke({ action, user_id: userId });
  if (isConfirmed(action, res, now)) return { ok: true, banned_until: res.banned_until ?? null };
  const unknown = isUnknown(res);
  const partial = unknown || res?.partial === true;
  const serverText = typeof res?.message === "string" && res.message.trim() ? res.message : null;
  const message = unknown
    ? UNKNOWN_TEXT
    : partial
      ? serverText ?? PARTIAL_TEXT
      : serverText ?? defaultFailureText(action);
  return { ok: false, message, partial, unknown };
}

/**
 * The toggle on the Users table. Returns the list to render: unchanged on any
 * failure (the switch reverts), with is_active updated only after confirmation.
 */
export async function applyActiveChange({ users, userId, active, invoke, now }) {
  const r = await setLoginActive({ userId, active, invoke, now });
  if (!r.ok) return { ok: false, users, message: r.message, partial: r.partial, unknown: r.unknown };
  return {
    ok: true,
    users: users.map((u) => (u.id === userId ? { ...u, is_active: active } : u)),
    message: null,
    partial: false,
  };
}

/**
 * Open requests: locks (pending or failed) and FAILED unlocks. A pending unlock -
 * what a SQL-made reactivation leaves behind - is never listed or run.
 */
export async function listPendingLocks(invoke = invokeSetUserLock) {
  const res = await invoke({ action: "list_pending" });
  return res?.ok === true && Array.isArray(res.requests) ? res.requests : [];
}

/**
 * Re-run one queued request. `confirmUnlock` is sent ONLY by an administrator's
 * click on Retry; the page-load sweep never sets it, so it can never unban.
 */
export async function retryPendingLock(requestId, { confirmUnlock = false } = {}, invoke = invokeSetUserLock) {
  const body = { action: "retry", request_id: requestId };
  if (confirmUnlock) body.confirm_unlock = true;
  const res = await invoke(body);
  return { ok: res?.ok === true, stale: res?.stale === true };
}

/**
 * On opening User Management: retry every queued LOCK once (a lock that failed
 * fails safe), then report what is still open. Unlock requests are listed for
 * the Retry button but are never run here. This is the whole retry mechanism -
 * no scheduler is involved.
 */
export async function sweepPendingLocks(invoke = invokeSetUserLock) {
  const first = await listPendingLocks(invoke);
  const locks = first.filter((r) => r.action === "lock");
  for (const req of locks) {
    await retryPendingLock(req.id, {}, invoke);
  }
  return locks.length === 0 ? first : listPendingLocks(invoke);
}

/** The Retry button: an administrator's click, so failed unlocks are confirmed. */
export async function retryAllFromClick(requests, invoke = invokeSetUserLock) {
  for (const req of requests) {
    await retryPendingLock(req.id, { confirmUnlock: req.action === "unlock" }, invoke);
  }
  return listPendingLocks(invoke);
}

// ── Reset sign-in code (owner decision 2026-12-29) ───────────────────────────
// Asks set-user-lock to remove the person's authenticator (MFA factor) so the CRM
// makes them set up a new one at their next sign-in. Shown as done only when the
// function says ok (it reads the factors back and finds none left).
export const RESET_MFA_FAILED_TEXT = "Could not reset the sign-in code. Try again in a minute.";

export async function resetSignInCode(userId, client = supabase) {
  const res = await invokeSetUserLock({ action: "reset_mfa", user_id: userId }, client);
  if (res?.ok === true) return { ok: true, message: res.message || "Sign-in code reset." };
  return { ok: false, message: (typeof res?.message === "string" && res.message) || RESET_MFA_FAILED_TEXT };
}
