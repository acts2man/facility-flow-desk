/**
 * Reset a person's sign-in code (second sign-in step) from User Management.
 *
 * Owner decision 2026-12-29: when someone gets a new phone and their authenticator
 * app was only on the old one, an account administrator removes their authenticator
 * so that, at the next sign-in, the CRM asks them to set up a new one
 * (PreAuthBoot -> ForceMfaEnroll). Before this the only way was the Supabase
 * dashboard or a data migration.
 *
 * What it does, in order: list the person's MFA factors, delete every one, end
 * their sessions and refresh tokens (a lost phone that is still signed in is cut
 * off), then READ the factors back. `ok: true` only when that read shows none left.
 * Nothing else about the login changes: no password, role, home or is_active.
 *
 * Refused: your own login (use Account Security), and the owner's login by anyone
 * but the owner. The caller check (can_administer_user_accounts) is done by the
 * edge function before this runs.
 *
 * Pure: every outside call goes through MfaResetDeps, so the order and the failure
 * paths are tested without a network (see __tests__/mfaReset.test.ts).
 */

import { isOwner } from "./userLock.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type MfaProfile = { id: string; email: string | null };

export type MfaResetDeps = {
  getProfile(id: string): Promise<MfaProfile | null>;
  listFactorIds(id: string): Promise<{ ok: true; ids: string[] } | { ok: false; error: string }>;
  deleteFactor(userId: string, factorId: string): Promise<{ ok: true } | { ok: false; error: string }>;
  revokeSessions(id: string): Promise<{ ok: true } | { ok: false; error: string }>;
  audit(entry: { target: string; removed: number; sessions_ended: boolean; result: string }): Promise<void>;
};

export type MfaResetResult =
  | { ok: true; removed: number; sessions_ended: boolean; message: string }
  | { ok: false; code: string; message: string; removed: number };

export const MFA_RESET_TEXT = {
  done: "Sign-in code reset. Next time they sign in, the CRM will ask them to set up their authenticator again.",
  nothing: "They had no authenticator set up. Next time they sign in, the CRM will ask them to set one up.",
  self: "To change your own authenticator, use Account Security.",
  owner: "Only the owner can reset the owner's sign-in code.",
  notFound: "That login was not found.",
  failed: "Could not reset the sign-in code. Try again in a minute.",
  partial: "The sign-in code may only be partly reset. Try again; if it still fails, ask for help.",
};

export function parseMfaReset(body: unknown): { ok: true; user_id: string } | { ok: false; error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  if (b.action !== "reset_mfa") return { ok: false, error: "action must be reset_mfa" };
  return typeof b.user_id === "string" && UUID.test(b.user_id)
    ? { ok: true, user_id: b.user_id }
    : { ok: false, error: "user_id must be a uuid" };
}

export async function runMfaReset(
  targetId: string,
  caller: { id: string; email: string | null },
  deps: MfaResetDeps,
): Promise<MfaResetResult> {
  if (targetId === caller.id) return { ok: false, code: "self", message: MFA_RESET_TEXT.self, removed: 0 };

  const profile = await deps.getProfile(targetId);
  if (!profile) return { ok: false, code: "not_found", message: MFA_RESET_TEXT.notFound, removed: 0 };
  if (isOwner(profile) && !isOwner(caller)) {
    return { ok: false, code: "owner", message: MFA_RESET_TEXT.owner, removed: 0 };
  }

  const before = await deps.listFactorIds(targetId);
  if (!before.ok) return { ok: false, code: "list_failed", message: MFA_RESET_TEXT.failed, removed: 0 };

  let removed = 0;
  for (const factorId of before.ids) {
    const r = await deps.deleteFactor(targetId, factorId);
    if (!r.ok) {
      await safeAudit(deps, { target: targetId, removed, sessions_ended: false, result: "delete_failed" });
      return {
        ok: false, code: "delete_failed",
        message: removed > 0 ? MFA_RESET_TEXT.partial : MFA_RESET_TEXT.failed, removed,
      };
    }
    removed += 1;
  }

  const revoked = await deps.revokeSessions(targetId);
  const sessionsEnded = revoked.ok;

  const after = await deps.listFactorIds(targetId);
  if (!after.ok || after.ids.length > 0) {
    await safeAudit(deps, { target: targetId, removed, sessions_ended: sessionsEnded, result: "not_confirmed" });
    return { ok: false, code: "not_confirmed", message: MFA_RESET_TEXT.partial, removed };
  }

  await safeAudit(deps, {
    target: targetId, removed, sessions_ended: sessionsEnded, result: removed > 0 ? "reset" : "nothing_to_reset",
  });
  return {
    ok: true, removed, sessions_ended: sessionsEnded,
    message: removed > 0 ? MFA_RESET_TEXT.done : MFA_RESET_TEXT.nothing,
  };
}

async function safeAudit(deps: MfaResetDeps, entry: Parameters<MfaResetDeps["audit"]>[0]) {
  try {
    await deps.audit(entry);
  } catch (_e) {
    // The audit row is a record, not a gate: a failed write never changes the answer.
  }
}
