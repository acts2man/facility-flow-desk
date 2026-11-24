/**
 * Leaver-lock decision logic for the `set-user-lock` edge function.
 *
 * Plain TypeScript: no Deno globals, no remote imports, every side effect is an
 * injected dependency, so the ORDER of operations and what happens when each one
 * fails is unit-tested (see __tests__/userLock.test.ts) instead of trusted.
 *
 * LOCK  (is_active -> false)         UNLOCK (is_active -> true)
 *   1. refuse the owner                1. read the Auth ban state
 *   2. read the Auth ban state         2. flip is_active = true
 *   3. refuse the last administrator   3. ban_duration "none"
 *   4. flip is_active = false          4. verify banned_until is null
 *   5. ban 876000h                     5. close the request
 *   6. end sessions + refresh tokens
 *   7. verify banned_until is future
 *   8. close the request
 *
 * The flip ALWAYS comes first, so:
 *   - A refusal by the database (owner / last administrator) happens before any
 *     Auth call: banned_until is never touched.
 *   - "ban succeeds, flip fails" cannot happen: the ban is only attempted after
 *     the flip succeeded.
 *   - "flip succeeds, Auth step fails" is undone: flip back, then restore the
 *     ban state we found. The UI is told what really happened (`partial`).
 *
 * Fail-closed bias for the one case that cannot be fully undone: the account is
 * left deactivated / banned, with a `failed` request that User Management lists
 * and retries. It is never left active-and-unbanded by a failed lock.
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
  /** Something could not be undone. A failed request is queued for retry. */
  partial: boolean;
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

export interface LockDeps {
  getProfile(id: string): Promise<ProfileRow | null>;
  isAdmin(id: string): Promise<boolean>;
  /** Active administrators other than `id` whose login is not banned. */
  countOtherAdmins(id: string): Promise<number>;
  getBannedUntil(id: string): Promise<Step<{ banned_until: string | null }>>;
  setActive(id: string, value: boolean): Promise<Step>;
  setBan(id: string, duration: string): Promise<Step<{ banned_until: string | null }>>;
  revokeSessions(id: string): Promise<Step<{ detail?: unknown }>>;
  closeRequests(
    id: string,
    action: LockAction,
    status: "done" | "failed",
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

export function userMessage(action: LockAction, code: LockErrorCode, partial = false): string {
  if (partial) {
    return action === "lock"
      ? "The lock was only partly applied and will be retried. Use Retry in the notice at the top of this page."
      : "The unlock was only partly applied and will be retried. Use Retry in the notice at the top of this page.";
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
  o: { rolled_back?: boolean; partial?: boolean } = {},
): LockFailure {
  const partial = o.partial === true;
  return {
    ok: false,
    action,
    code,
    message: userMessage(action, code, partial),
    rolled_back: o.rolled_back === true,
    partial,
  };
}

function mapFlipFailure(hint?: string | null): LockErrorCode {
  if (hint === "owner_account") return "owner_account";
  if (hint === "last_active_administrator") return "last_administrator";
  return "flip_failed";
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
    const f = await d.setActive(id, false);
    if (!f.ok) return fail("lock", mapFlipFailure(f.hint)); // nothing banned yet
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
  // report success over a state that no longer matches; leave the newest
  // request open so the retry on page load converges Auth to is_active.
  const seen = await d.getProfile(id);
  if (!seen || seen.is_active !== false) {
    await d.closeRequests(id, "lock", "failed", { error: "is_active changed while locking" });
    return fail("lock", "verify_failed", { partial: true });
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
    // Retry of an already-inactive account: there is no flip to undo. State is
    // as before the attempt; the request stays failed for another retry.
    await d.closeRequests(id, "lock", "failed", { error: o.error });
    return fail("lock", o.code);
  }
  // Flip back first (fail-closed ordering: if this fails the account stays
  // deactivated, and the ban we may have applied stays too).
  const back = await d.setActive(id, true);
  if (!back.ok) {
    await d.closeRequests(id, "lock", "failed", { error: `${o.error}; could not restore is_active: ${back.error}` });
    return fail("lock", o.code, { partial: true });
  }
  // Active again. Lift the ban unless a live ban already existed BEFORE this
  // attempt. A past (expired) timestamp is not a live ban: GoTrue keeps the
  // column value after expiry, and our 876000h ban must not outlive a rollback.
  if (!isFuture(o.before, d.now())) {
    const un = await d.setBan(id, UNLOCK_BAN_DURATION);
    if (!un.ok) {
      await d.closeRequests(id, "unlock", "failed", { error: `${o.error}; could not lift ban: ${un.error}` });
      return fail("lock", o.code, { partial: true });
    }
  }
  await d.closeRequests(id, "unlock", "done", { banned_until: o.before });
  return fail("lock", o.code, { rolled_back: true });
}

// ── UNLOCK ──────────────────────────────────────────────────────────────────

export async function runUnlock(id: string, d: LockDeps): Promise<LockResult> {
  const profile = await d.getProfile(id);
  if (!profile) return fail("unlock", "not_found");

  const before = await d.getBannedUntil(id);
  if (!before.ok) return fail("unlock", "auth_read_failed");

  let flipped = false;
  if (profile.is_active !== true) {
    const f = await d.setActive(id, true);
    if (!f.ok) return fail("unlock", "flip_failed"); // ban untouched
    flipped = true;
  }

  const undo = async (code: LockErrorCode, error: string): Promise<LockFailure> => {
    if (!flipped) {
      await d.closeRequests(id, "unlock", "failed", { error });
      return fail("unlock", code);
    }
    const back = await d.setActive(id, false);
    if (!back.ok) {
      // Active in the app, still banned in Auth: fail-closed (cannot sign in).
      await d.closeRequests(id, "unlock", "failed", { error: `${error}; could not restore is_active: ${back.error}` });
      return fail("unlock", code, { partial: true });
    }
    // Deactivated again (the trigger queued a lock request). The unban may have
    // been applied even if we could not read it back, so the ban is RE-APPLIED
    // and verified; the lock request is closed only when that is confirmed.
    const reban = await d.setBan(id, LOCK_BAN_DURATION);
    const rerev = reban.ok ? await d.revokeSessions(id) : reban;
    const reread = rerev.ok ? await d.getBannedUntil(id) : rerev;
    if (reban.ok && rerev.ok && reread.ok && isFuture(reread.banned_until, d.now())) {
      await d.closeRequests(id, "lock", "done", { banned_until: reread.banned_until });
      return fail("unlock", code, { rolled_back: true });
    }
    await d.closeRequests(id, "lock", "failed", { error: `${error}; could not re-apply the lock` });
    return fail("unlock", code, { partial: true });
  };

  const un = await d.setBan(id, UNLOCK_BAN_DURATION);
  if (!un.ok) return undo("ban_failed", un.error);

  const after = await d.getBannedUntil(id);
  if (!after.ok) return undo("verify_failed", after.error);
  if (after.banned_until !== null && isFuture(after.banned_until, d.now())) {
    return undo("verify_failed", "banned_until is still set");
  }

  const seen = await d.getProfile(id);
  if (!seen || seen.is_active !== true) {
    await d.closeRequests(id, "unlock", "failed", { error: "is_active changed while unlocking" });
    return fail("unlock", "verify_failed", { partial: true });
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

/**
 * A request is only retried while it still describes what the profile says:
 * a `lock` needs is_active = false, an `unlock` needs is_active = true.
 * Anything else was overtaken by a later change and is closed as stale.
 */
export function planRetry(req: RequestRow, profile: ProfileRow | null): "run" | "stale" {
  if (!profile) return "stale";
  if (req.status !== "pending" && req.status !== "failed") return "stale";
  if (req.action === "lock") return profile.is_active === false ? "run" : "stale";
  return profile.is_active === true ? "run" : "stale";
}

// ── request body ────────────────────────────────────────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ParsedRequest =
  | { kind: "set"; action: LockAction; user_id: string }
  | { kind: "list_pending" }
  | { kind: "retry"; request_id: string }
  | { kind: "invalid"; error: string };

export function parseRequest(body: unknown): ParsedRequest {
  const b = (body ?? {}) as Record<string, unknown>;
  const action = b.action;
  if (action === "list_pending") return { kind: "list_pending" };
  if (action === "retry") {
    return typeof b.request_id === "string" && UUID.test(b.request_id)
      ? { kind: "retry", request_id: b.request_id }
      : { kind: "invalid", error: "request_id must be a uuid" };
  }
  if (action === "lock" || action === "unlock") {
    return typeof b.user_id === "string" && UUID.test(b.user_id)
      ? { kind: "set", action, user_id: b.user_id }
      : { kind: "invalid", error: "user_id must be a uuid" };
  }
  return { kind: "invalid", error: "action must be lock, unlock, list_pending or retry" };
}
