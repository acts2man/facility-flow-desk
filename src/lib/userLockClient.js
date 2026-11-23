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
  "This change was only partly applied and will be retried. Use Retry in the notice at the top of this page.";

const FUNCTION_NAME = "set-user-lock";

/** One call to the edge function. Never throws; transport errors become { ok:false }. */
export async function invokeSetUserLock(body, client = supabase) {
  try {
    const { data, error } = await client.functions.invoke(FUNCTION_NAME, { body });
    if (error) return { ok: false, code: "request_failed" };
    if (!data || typeof data !== "object") return { ok: false, code: "bad_response" };
    return data;
  } catch {
    return { ok: false, code: "request_failed" };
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

/**
 * Lock or unlock one login.
 * @returns {Promise<{ok:true, banned_until:string|null} | {ok:false, message:string, partial:boolean}>}
 */
export async function setLoginActive({ userId, active, invoke = invokeSetUserLock, now = Date.now() }) {
  const action = active ? "unlock" : "lock";
  const res = await invoke({ action, user_id: userId });
  if (isConfirmed(action, res, now)) return { ok: true, banned_until: res.banned_until ?? null };
  const partial = res?.partial === true;
  const message = partial
    ? PARTIAL_TEXT
    : typeof res?.message === "string" && res.message.trim()
      ? res.message
      : defaultFailureText(action);
  return { ok: false, message, partial };
}

/**
 * The toggle on the Users table. Returns the list to render: unchanged on any
 * failure (the switch reverts), with is_active updated only after confirmation.
 */
export async function applyActiveChange({ users, userId, active, invoke, now }) {
  const r = await setLoginActive({ userId, active, invoke, now });
  if (!r.ok) return { ok: false, users, message: r.message, partial: r.partial };
  return {
    ok: true,
    users: users.map((u) => (u.id === userId ? { ...u, is_active: active } : u)),
    message: null,
    partial: false,
  };
}

/** Lock / unlock requests an earlier attempt left pending or failed. */
export async function listPendingLocks(invoke = invokeSetUserLock) {
  const res = await invoke({ action: "list_pending" });
  return res?.ok === true && Array.isArray(res.requests) ? res.requests : [];
}

/** Re-run one queued request. A stale request is closed by the function. */
export async function retryPendingLock(requestId, invoke = invokeSetUserLock) {
  const res = await invoke({ action: "retry", request_id: requestId });
  return { ok: res?.ok === true, stale: res?.stale === true };
}

/**
 * On opening User Management: retry everything queued once, then report what is
 * still open. This is the whole retry mechanism - no scheduler is involved.
 */
export async function sweepPendingLocks(invoke = invokeSetUserLock) {
  const first = await listPendingLocks(invoke);
  for (const req of first) {
    await retryPendingLock(req.id, invoke);
  }
  return first.length === 0 ? [] : listPendingLocks(invoke);
}
