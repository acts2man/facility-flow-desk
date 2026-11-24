/**
 * Leaver-lock decision logic for the `set-user-lock` edge function.
 *
 * Plain TypeScript: no Deno globals, no remote imports, every side effect is an
 * injected dependency, so the ORDER of operations and what happens when each one
 * fails is unit-tested (see __tests__/userLock.test.ts, whose fake models the
 * auth_lock_request ROWS and the trigger that writes them).
 *
 * LOCK  (is_active -> false)         UNLOCK (is_active -> true)
 *   1. refuse the owner                1. read the Auth ban state
 *   2. read the Auth ban state         2. flip is_active = true
 *   3. refuse the last administrator   3. ban_duration "none"
 *   4. flip is_active = false          4. verify banned_until is null
 *   5. ban 876000h                     5. re-read is_active, close the request
 *   6. end sessions + refresh tokens
 *   7. verify banned_until is future
 *   8. re-read is_active, close the request
 *
 * The flip ALWAYS comes first, so a database refusal (owner / last
 * administrator) happens before any Auth call: banned_until is never touched.
 * "Ban succeeds, flip fails" cannot happen: the ban is only attempted after the
 * flip succeeded.
 *
 * QUEUE RULES (auth_lock_request):
 *   - The trigger SUPERSEDES every open row for the user on each is_active
 *     change and queues one pending row for the NEW state. So a run's own row can
 *     already be superseded by someone else's change.
 *   - Whenever a run cannot finish, it leaves an OPEN (failed) row for the
 *     state the user is in NOW, inserting one if none matches (closeRequests).
 *     A lock row is re-run automatically when an administrator opens User
 *     Management. An UNLOCK row is never run automatically: unbanning happens
 *     only when an administrator clicks it (see planRetry).
 *   - A request is closed `done` only after the Auth state was read back.
 */

export const OWNER_USER_ID = "41e48971-5109-4b7f-b81c-02177f6cf06a";
export const OWNER_EMAIL = "troy@reputationguardians.net";
export const LOCK_BAN_DURATION = "876000h";
export const UNLOCK_BAN_DURATION = "none";

export type LockAction = "lock" | "unlock";

export type LockErrorCode =
  | "not_found"
  | "owner_account"
  | "last_administrator"
  | "auth_read_failed"
  | "flip_failed"
  | "ban_failed"
  | "revoke_failed"
  | "verify_failed";

export interface LockFailure {
  ok: false;
  action: LockAction;
  code: LockErrorCode;
  message: string;
  /** The flip was undone and the Auth state restored: nothing changed. */
  rolled_back: boolean;
  /** Something could not be undone / confirmed. A failed request is queued. */
  partial: boolean;
  /** Which request was left open (what a retry will try to do), if any. */
  queued: LockAction | null;
}

export interface LockSuccess {
  ok: true;
  action: LockAction;
  is_active: boolean;
  banned_until: string | null;
  sessions?: unknown;
}

export type LockResult = LockSuccess | LockFailure;

export interface ProfileRow {
  id: string;
  email: string | null;
  role: string | null;
  is_active: boolean | null;
}

export type Step<T = Record<string, never>> = ({ ok: true } & T) | { ok: false; error: string; hint?: string | null };

export type CloseStatus = "done" | "failed" | "superseded";

export interface LockDeps {
  getProfile(id: string): Promise<ProfileRow | null>;
  isAdmin(id: string): Promise<boolean>;
  /** Active administrators other than `id` whose login is not banned. */
  countOtherAdmins(id: string): Promise<number>;
  getBannedUntil(id: string): Promise<Step<{ banned_until: string | null }>>;
  setActive(id: string, value: boolean): Promise<Step>;
  setBan(id: string, duration: string): Promise<Step<{ banned_until: string | null }>>;
  revokeSessions(id: string): Promise<Step<{ detail?: unknown }>>;
  /**
   * Update the OPEN (pending/failed) requests of this user and action. When
   * `status` is `failed` and NO open row matches, a failed row is inserted, so
   * a failure can never vanish from the queue.
   */
  closeRequests(
    id: string,
    action: LockAction,
    status: CloseStatus,
    info: { error?: string; banned_until?: string | null },
  ): Promise<void>;
  now(): number;
}

export function isOwner(p: { id?: string | null; email?: string | null }): boolean {
  return p.id === OWNER_USER_ID || (p.email ?? "").trim().toLowerCase() === OWNER_EMAIL;
}

export function isFuture(banned_until: string | null | undefined, nowMs: number): boolean {
  if (!banned_until) return false;
  const t = Date.parse(banned_until);
  return Number.isFinite(t) && t > nowMs;
}

const REASONS: Partial<Record<LockErrorCode, string>> = {
  not_found: "That user was not found.",
  owner_account: "The owner account cannot be locked.",
  last_administrator: "This is the last active administrator.",
};

export const UNKNOWN_TEXT =
  "Could not confirm this change. It may or may not have been applied: check the list, and use Retry in the notice at the top of this page if one appears.";

export function userMessage(
  action: LockAction,
  code: LockErrorCode,
  partial = false,
  queued: LockAction | null = null,
): string {
  if (partial) {
    if (queued === "lock") {
      return "This login is deactivated, but its sign-in could not be locked yet. It will be retried when an administrator opens User Management.";
    }
    if (queued === "unlock") {
      return "This login is active, but its sign-in could not be unlocked. Use Retry in the notice at the top of this page to finish.";
    }
    return "The change was only partly applied. Check the list and use Retry in the notice at the top of this page.";
  }
  const head = action === "lock"
    ? "Could not lock this login. No change was made."
    : "Could not unlock this login. No change was made.";
  const why = REASONS[code];
  return why ? `${head} ${why}` : head;
}

function fail(
  action: LockAction,
  code: LockErrorCode,
  o: { rolled_back?: boolean; partial?: boolean; queued?: LockAction | null } = {},
): LockFailure {
  const partial = o.partial === true;
  const queued = o.queued ?? null;
  return {
    ok: false,
    action,
    code,
    message: userMessage(action, code, partial, queued),
    rolled_back: o.rolled_back === true,
    partial,
    queued,
  };
}

function mapFlipFailure(hint?: string | null): LockErrorCode {
  if (hint === "owner_account") return "owner_account";
  if (hint === "last_active_administrator") return "last_administrator";
  return "flip_failed";
}

async function reread(d: LockDeps, id: string): Promise<ProfileRow | null> {
  try {
    return await d.getProfile(id);
  } catch (_e) {
    return null;
  }
}

/**
 * Flip is_active. A database REFUSAL (owner / last administrator) is definitive.
 * Any other error is ambiguous - the update may have committed while the reply
 * was lost - so the profile is read back before deciding nothing changed.
 */
async function flip(
  id: string,
  value: boolean,
  d: LockDeps,
): Promise<{ ok: true } | { ok: false; hint: string | null; unknown: boolean }> {
  const f = await d.setActive(id, value);
  if (f.ok) return { ok: true };
  if (f.hint === "owner_account" || f.hint === "last_active_administrator") {
    return { ok: false, hint: f.hint, unknown: false };
  }
  try {
    const p = await d.getProfile(id);
    if (p && p.is_active === value) return { ok: true };
    return { ok: false, hint: f.hint ?? null, unknown: false };
  } catch (_e) {
    return { ok: false, hint: f.hint ?? null, unknown: true };
  }
}

/** The queue action that matches where the user is NOW (fail-closed when unknown). */
function currentAction(seen: ProfileRow | null): LockAction {
  return seen?.is_active === true ? "unlock" : "lock";
}

// ── LOCK ────────────────────────────────────────────────────────────────────

export async function runLock(id: string, d: LockDeps): Promise<LockResult> {
  const profile = await d.getProfile(id);
  if (!profile) return fail("lock", "not_found");
  if (isOwner(profile)) return fail("lock", "owner_account");

  const before = await d.getBannedUntil(id);
  if (!before.ok) return fail("lock", "auth_read_failed");

  let flipped = false;
  if (profile.is_active !== false) {
    // Early refusal. The database trigger is still the authority.
    if ((await d.isAdmin(id)) && (await d.countOtherAdmins(id)) === 0) {
      return fail("lock", "last_administrator");
    }
    const f = await flip(id, false, d);
    if (!f.ok) {
      if (f.unknown) {
        await d.closeRequests(id, "lock", "failed", { error: "could not confirm the is_active update" });
        return fail("lock", "flip_failed", { partial: true, queued: "lock" });
      }
      return fail("lock", mapFlipFailure(f.hint)); // nothing banned yet
    }
    flipped = true;
  }

  const undo = (code: LockErrorCode, error: string) => undoLock(id, d, { flipped, before: before.banned_until, code, error });

  const ban = await d.setBan(id, LOCK_BAN_DURATION);
  if (!ban.ok) return undo("ban_failed", ban.error);

  const rev = await d.revokeSessions(id);
  if (!rev.ok) return undo("revoke_failed", rev.error);

  const after = await d.getBannedUntil(id);
  if (!after.ok) return undo("verify_failed", after.error);
  if (!isFuture(after.banned_until, d.now())) return undo("verify_failed", "banned_until is not in the future");

  // Another administrator may have changed this user while we worked. Do not
  // report success over a state that no longer matches: leave an OPEN request
  // for where the user is NOW (our own row may have been superseded by theirs).
  const seen = await reread(d, id);
  if (!seen || seen.is_active !== false) {
    const cur = currentAction(seen);
    await d.closeRequests(id, cur, "failed", { error: "is_active changed while locking" });
    return fail("lock", "verify_failed", { partial: true, queued: cur });
  }

  await d.closeRequests(id, "lock", "done", { banned_until: after.banned_until });
  return { ok: true, action: "lock", is_active: false, banned_until: after.banned_until, sessions: rev.detail };
}

async function undoLock(
  id: string,
  d: LockDeps,
  o: { flipped: boolean; before: string | null; code: LockErrorCode; error: string },
): Promise<LockFailure> {
  if (!o.flipped) {
    // Retry of an already-inactive account (or a stale edit form): there is no
    // flip to undo and the person must stay deactivated. The ban may already be
    // applied, so only a plain ban failure is "nothing changed".
    await d.closeRequests(id, "lock", "failed", { error: o.error });
    return fail("lock", o.code, o.code === "ban_failed" ? { queued: "lock" } : { partial: true, queued: "lock" });
  }
  // Flip back first (fail-closed ordering: if this fails the account stays
  // deactivated, and the ban we may have applied stays too).
  const back = await d.setActive(id, true);
  if (!back.ok) {
    await d.closeRequests(id, "lock", "failed", { error: `${o.error}; could not restore is_active: ${back.error}` });
    return fail("lock", o.code, { partial: true, queued: "lock" });
  }
  // Active again; the trigger superseded our lock row and queued an unlock row.
  if (!isFuture(o.before, d.now())) {
    // No LIVE ban before the attempt (an expired timestamp is not live: GoTrue
    // keeps it after expiry). Lift ours, then READ BACK before closing anything.
    const un = await d.setBan(id, UNLOCK_BAN_DURATION);
    const chk = un.ok ? await d.getBannedUntil(id) : un;
    if (!un.ok || !chk.ok || isFuture(chk.banned_until, d.now())) {
      await d.closeRequests(id, "unlock", "failed", { error: `${o.error}; could not lift ban` });
      return fail("lock", o.code, { partial: true, queued: "unlock" });
    }
    await d.closeRequests(id, "unlock", "done", { banned_until: null });
    return fail("lock", o.code, { rolled_back: true });
  }
  // A LIVE ban existed before: our 876000h ban replaced its expiry, so put an
  // equivalent ban back (rounded UP to whole hours), verify, and close the
  // queued unlock as superseded - the account is exactly as we found it.
  const hours = Math.max(1, Math.ceil((Date.parse(o.before as string) - d.now()) / 3_600_000));
  const rs = await d.setBan(id, `${hours}h`);
  const chk = rs.ok ? await d.getBannedUntil(id) : rs;
  if (rs.ok && chk.ok && isFuture(chk.banned_until, d.now())) {
    await d.closeRequests(id, "unlock", "superseded", { banned_until: chk.banned_until });
    return fail("lock", o.code, { rolled_back: true });
  }
  await d.closeRequests(id, "unlock", "failed", { error: `${o.error}; could not restore the earlier ban` });
  return fail("lock", o.code, { partial: true, queued: "unlock" });
}

// ── UNLOCK ──────────────────────────────────────────────────────────────────

export async function runUnlock(id: string, d: LockDeps): Promise<LockResult> {
  const profile = await d.getProfile(id);
  if (!profile) return fail("unlock", "not_found");

  const before = await d.getBannedUntil(id);
  if (!before.ok) return fail("unlock", "auth_read_failed");

  let flipped = false;
  if (profile.is_active !== true) {
    const f = await flip(id, true, d);
    if (!f.ok) {
      if (f.unknown) {
        await d.closeRequests(id, "unlock", "failed", { error: "could not confirm the is_active update" });
        return fail("unlock", "flip_failed", { partial: true, queued: "unlock" });
      }
      return fail("unlock", "flip_failed"); // ban untouched
    }
    flipped = true;
  }

  const undo = async (code: LockErrorCode, error: string): Promise<LockFailure> => {
    if (!flipped) {
      // Already active (an explicit retry): nothing to flip back. The unban may
      // or may not have taken effect, so a failed read-back is partial.
      await d.closeRequests(id, "unlock", "failed", { error });
      return fail("unlock", code, code === "verify_failed" ? { partial: true, queued: "unlock" } : { queued: "unlock" });
    }
    const back = await d.setActive(id, false);
    if (!back.ok) {
      // Active in the app. The ban state is whatever the failed step left.
      await d.closeRequests(id, "unlock", "failed", { error: `${error}; could not restore is_active: ${back.error}` });
      return fail("unlock", code, { partial: true, queued: "unlock" });
    }
    // Deactivated again (the trigger queued a lock request). The unban may have
    // been applied even if we could not read it back, so the ban is RE-APPLIED
    // and verified; the lock request is closed only when that is confirmed.
    const reban = await d.setBan(id, LOCK_BAN_DURATION);
    const rerev = reban.ok ? await d.revokeSessions(id) : reban;
    const reread2 = rerev.ok ? await d.getBannedUntil(id) : rerev;
    if (reban.ok && rerev.ok && reread2.ok && isFuture(reread2.banned_until, d.now())) {
      await d.closeRequests(id, "lock", "done", { banned_until: reread2.banned_until });
      return fail("unlock", code, { rolled_back: true });
    }
    await d.closeRequests(id, "lock", "failed", { error: `${error}; could not re-apply the lock` });
    return fail("unlock", code, { partial: true, queued: "lock" });
  };

  const un = await d.setBan(id, UNLOCK_BAN_DURATION);
  if (!un.ok) return undo("ban_failed", un.error);

  const after = await d.getBannedUntil(id);
  if (!after.ok) return undo("verify_failed", after.error);
  if (after.banned_until !== null && isFuture(after.banned_until, d.now())) {
    return undo("verify_failed", "banned_until is still set");
  }

  const seen = await reread(d, id);
  if (!seen || seen.is_active !== true) {
    const cur = currentAction(seen);
    await d.closeRequests(id, cur, "failed", { error: "is_active changed while unlocking" });
    return fail("unlock", "verify_failed", { partial: true, queued: cur });
  }

  await d.closeRequests(id, "unlock", "done", { banned_until: null });
  return { ok: true, action: "unlock", is_active: true, banned_until: null };
}

// ── RETRY of a queued request ───────────────────────────────────────────────

export interface RequestRow {
  id: string;
  user_id: string;
  action: LockAction;
  status: string;
}

export type RetryPlan = "run" | "stale" | "needs_click";

/**
 * A request is only retried while it still describes what the profile says:
 * a `lock` needs is_active = false, an `unlock` needs is_active = true; anything
 * else was overtaken by a later change and is closed as stale.
 *
 * AN UNLOCK IS NEVER RUN AUTOMATICALLY. It runs only when it is a FAILED
 * attempt (an administrator tried it from the UI) AND the caller says an
 * administrator clicked it (`confirmUnlock`). A pending unlock - which is what a
 * SQL-made reactivation leaves behind - is never run by the page-load sweep.
 */
export function planRetry(req: RequestRow, profile: ProfileRow | null, opts: { confirmUnlock?: boolean } = {}): RetryPlan {
  if (!profile) return "stale";
  if (req.status !== "pending" && req.status !== "failed") return "stale";
  if (req.action === "lock") return profile.is_active === false ? "run" : "stale";
  if (profile.is_active !== true) return "stale";
  return req.status === "failed" && opts.confirmUnlock === true ? "run" : "needs_click";
}

// ── request body ────────────────────────────────────────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ParsedRequest =
  | { kind: "set"; action: LockAction; user_id: string }
  | { kind: "list_pending" }
  | { kind: "retry"; request_id: string; confirm_unlock: boolean }
  | { kind: "invalid"; error: string };

export function parseRequest(body: unknown): ParsedRequest {
  const b = (body ?? {}) as Record<string, unknown>;
  const action = b.action;
  if (action === "list_pending") return { kind: "list_pending" };
  if (action === "retry") {
    return typeof b.request_id === "string" && UUID.test(b.request_id)
      ? { kind: "retry", request_id: b.request_id, confirm_unlock: b.confirm_unlock === true }
      : { kind: "invalid", error: "request_id must be a uuid" };
  }
  if (action === "lock" || action === "unlock") {
    return typeof b.user_id === "string" && UUID.test(b.user_id)
      ? { kind: "set", action, user_id: b.user_id }
      : { kind: "invalid", error: "user_id must be a uuid" };
  }
  return { kind: "invalid", error: "action must be lock, unlock, list_pending or retry" };
}
