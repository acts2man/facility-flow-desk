/**
 * set-user-lock (Supabase Edge Function)
 *
 * The ONLY code that calls the Supabase Auth admin API, and the only caller that
 * changes user_profile.is_active for the User Management screen. Locking a login
 * = is_active false + Auth ban (876000h) + sessions and refresh tokens ended.
 * Unlocking = is_active true + ban_duration "none". Nothing else is changed:
 * no role, no tab access, no department.
 *
 * Body (JSON), caller must be an account administrator
 * (public.can_administer_user_accounts(): platform admin or primary app_manager):
 *   { action: "lock" | "unlock", user_id }   -> LockResult
 *   { action: "list_pending" }                -> { ok, requests: [...] }
 *   { action: "retry", request_id, confirm_unlock? }
 *                                             -> LockResult | { ok, stale: true }
 *   { action: "reset_mfa", user_id }          -> MfaResetResult (owner decision
 *       2026-12-29: removes the person's authenticator so they set up a new one at
 *       next sign-in; rules and order in _shared/mfaReset.ts)
 *
 * RETRY RULES: a LOCK request may be retried by anyone with access (the page
 * does it on open). An UNLOCK request is never run automatically: it needs
 * status `failed` AND `confirm_unlock: true`, which only an administrator's click
 * on Retry sends. A pending unlock (what a SQL-made reactivation leaves) is
 * never run by this function on its own.
 *
 * Business refusals and failures come back as HTTP 200 { ok: false, code,
 * message, rolled_back, partial } so the page can show the specific text. A
 * missing/invalid login is 401; a caller who is not an administrator is 403.
 * `ok: true` is returned only after the function has READ the Auth user back and
 * confirmed banned_until (lock: in the future; unlock: null).
 *
 * Order of operations and every failure path: _shared/userLock.ts (tested).
 *
 * Deploy with JWT verification ON (no --no-verify-jwt). No scheduler calls this
 * function: retries happen when an administrator opens User Management.
 */

import { createClient } from "jsr:@supabase/supabase-js@2";
import {
  type LockDeps,
  type LockResult,
  type ProfileRow,
  type RequestRow,
  type LockAction,
  type CloseStatus,
  parseRequest,
  planRetry,
  UNKNOWN_TEXT,
  runLock,
  runUnlock,
} from "../_shared/userLock.ts";
import { type MfaResetDeps, parseMfaReset, runMfaReset } from "../_shared/mfaReset.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json({ ok: false, error: "POST only" }, 405);

  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!url || !serviceKey || !anonKey) return json({ ok: false, error: "server_misconfigured" }, 500);

  const authHeader = req.headers.get("Authorization") || "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!token) return json({ ok: false, error: "Not authenticated." }, 401);

  const service = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const asCaller = createClient(url, anonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: who, error: whoErr } = await service.auth.getUser(token);
  if (whoErr || !who?.user) return json({ ok: false, error: "Not authenticated." }, 401);
  const callerId = who.user.id;

  // Administrator check runs in Postgres as the caller (auth.uid() = caller).
  const { data: isAdmin, error: adminErr } = await asCaller.rpc("can_administer_user_accounts");
  if (adminErr) return json({ ok: false, error: "Could not verify administrator access." }, 500);
  if (isAdmin !== true) return json({ ok: false, error: "Only an administrator can lock or unlock a login." }, 403);

  let body: unknown = null;
  try {
    body = await req.json();
  } catch (_e) {
    body = null;
  }
  if ((body as { action?: unknown } | null)?.action === "reset_mfa") {
    const p = parseMfaReset(body);
    if (!p.ok) return json({ ok: false, error: p.error }, 400);
    try {
      return json(await runMfaReset(p.user_id, { id: callerId, email: who.user.email ?? null }, makeMfaDeps(service, callerId)));
    } catch (e) {
      console.error("[set-user-lock] reset_mfa unexpected", e instanceof Error ? e.message : e);
      return json({ ok: false, code: "unexpected", message: "Could not confirm the reset. Check again in a minute.", removed: 0 });
    }
  }

  const parsed = parseRequest(body);
  if (parsed.kind === "invalid") return json({ ok: false, error: parsed.error }, 400);

  const deps = makeDeps(service, callerId);

  try {
    if (parsed.kind === "list_pending") {
      const { data, error } = await service
        .from("auth_lock_request")
        .select("id, user_id, action, status, attempts, last_error, created_at")
        .in("status", ["pending", "failed"])
        // Locks (pending or failed) and only FAILED unlocks: a pending unlock is a
        // SQL-made change nobody attempted, and must not be offered or run.
        .or("action.eq.lock,status.eq.failed")
        .order("created_at", { ascending: true })
        .limit(100);
      if (error) return json({ ok: false, error: "Could not read pending lock requests." });
      return json({ ok: true, requests: data ?? [] });
    }

    if (parsed.kind === "set") {
      const result = parsed.action === "lock"
        ? await runLock(parsed.user_id, deps)
        : await runUnlock(parsed.user_id, deps);
      return json(result);
    }

    // retry
    const { data: row, error: rowErr } = await service
      .from("auth_lock_request")
      .select("id, user_id, action, status, attempts")
      .eq("id", parsed.request_id)
      .maybeSingle();
    if (rowErr || !row) return json({ ok: false, code: "not_found", message: "That lock request was not found." });
    const request = row as RequestRow & { attempts: number };
    const profile = await deps.getProfile(request.user_id);
    const plan = planRetry(request, profile, { confirmUnlock: parsed.confirm_unlock });
    if (plan === "stale") {
      await service.from("auth_lock_request")
        .update({ status: "superseded", updated_at: new Date().toISOString() })
        .eq("id", request.id).in("status", ["pending", "failed"]);
      return json({ ok: true, stale: true });
    }
    if (plan === "needs_click") {
      return json({
        ok: false, code: "needs_click",
        message: "Unlocking a login is never done automatically. An administrator has to click Retry on a failed unlock.",
        rolled_back: false, partial: false, queued: null,
      });
    }
    const result: LockResult = request.action === "lock"
      ? await runLock(request.user_id, deps)
      : await runUnlock(request.user_id, deps);
    return json(result);
  } catch (e) {
    console.error("[set-user-lock] unexpected", e instanceof Error ? e.message : e);
    // An unexpected error can land after the flip or the ban: say "unknown",
    // never "no change", and let the page re-read.
    return json({ ok: false, code: "unexpected", message: UNKNOWN_TEXT, rolled_back: false, partial: true, queued: null });
  }
});

function makeDeps(service: ReturnType<typeof createClient>, callerId: string): LockDeps {
  const errText = (e: unknown) => (e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e));

  return {
    now: () => Date.now(),

    async getProfile(id) {
      const { data, error } = await service
        .from("user_profile").select("id, email, role, is_active").eq("id", id).maybeSingle();
      if (error) throw new Error(error.message);
      return (data as ProfileRow | null) ?? null;
    },

    async isAdmin(id) {
      const { data, error } = await service.rpc("auth_lock_is_admin", { p_user_id: id });
      if (error) throw new Error(error.message);
      return data === true;
    },

    async countOtherAdmins(id) {
      const { data, error } = await service.rpc("auth_lock_active_admin_count", { p_exclude_user_id: id });
      if (error) throw new Error(error.message);
      return Number(data ?? 0);
    },

    async getBannedUntil(id) {
      const { data, error } = await service.auth.admin.getUserById(id);
      if (error || !data?.user) return { ok: false, error: error?.message ?? "user not found in Auth" };
      return { ok: true, banned_until: data.user.banned_until ?? null };
    },

    async setActive(id, value) {
      const { data, error } = await service
        .from("user_profile").update({ is_active: value }).eq("id", id).select("id");
      if (error) return { ok: false, error: error.message, hint: (error as { hint?: string }).hint ?? null };
      if (!data || data.length !== 1) return { ok: false, error: "user_profile row not updated" };
      // The trigger queued the request without a caller (service role has no
      // auth.uid()): stamp who asked. effective_actor_uuid keeps attribution
      // consistent with the rest of the audit trail; fall back to the raw id.
      try {
        const { data: actor } = await service.rpc("effective_actor_uuid", { p_uid: callerId });
        await service.from("auth_lock_request")
          .update({ requested_by: (actor as string | null) ?? callerId })
          .eq("user_id", id).eq("status", "pending").is("requested_by", null);
      } catch (_e) { /* attribution is best-effort; never blocks a lock */ }
      return { ok: true };
    },

    async setBan(id, duration) {
      const { data, error } = await service.auth.admin.updateUserById(id, { ban_duration: duration });
      if (error) return { ok: false, error: error.message };
      return { ok: true, banned_until: data?.user?.banned_until ?? null };
    },

    async revokeSessions(id) {
      const { data, error } = await service.rpc("auth_lock_revoke_sessions", { p_user_id: id });
      if (error) return { ok: false, error: error.message };
      return { ok: true, detail: data };
    },

    async closeRequests(id, action: LockAction, status: CloseStatus, info) {
      try {
        const { data: rows } = await service
          .from("auth_lock_request").select("id, attempts")
          .eq("user_id", id).eq("action", action).in("status", ["pending", "failed"]);
        const now = new Date().toISOString();
        const open = (rows ?? []) as { id: string; attempts: number }[];
        for (const r of open) {
          await service.from("auth_lock_request").update({
            status,
            attempts: (r.attempts ?? 0) + (status === "failed" ? 1 : 0),
            last_error: status === "done" ? null : (info.error ?? null),
            banned_until_after: info.banned_until ?? null,
            updated_at: now,
            completed_at: status === "failed" ? null : now,
          }).eq("id", r.id);
        }
        // A failure must never vanish: our own row may already have been
        // superseded by another change, so leave a failed row for this state.
        if (open.length === 0 && status === "failed") {
          await service.from("auth_lock_request").insert({
            user_id: id, action, status: "failed", attempts: 1,
            last_error: info.error ?? null,
          });
        }
      } catch (e) {
        console.error("[set-user-lock] could not update request row", errText(e));
      }
    },
  };
}

function makeMfaDeps(service: ReturnType<typeof createClient>, callerId: string): MfaResetDeps {
  return {
    async getProfile(id) {
      const { data, error } = await service.from("user_profile").select("id, email").eq("id", id).maybeSingle();
      if (error) throw new Error(error.message);
      return (data as { id: string; email: string | null } | null) ?? null;
    },
    async listFactorIds(id) {
      const { data, error } = await service.auth.admin.mfa.listFactors({ userId: id });
      if (error || !data) return { ok: false, error: error?.message ?? "no factor list" };
      return { ok: true, ids: (data.factors ?? []).map((f: { id: string }) => f.id) };
    },
    async deleteFactor(userId, factorId) {
      const { error } = await service.auth.admin.mfa.deleteFactor({ id: factorId, userId });
      return error ? { ok: false, error: error.message } : { ok: true };
    },
    async revokeSessions(id) {
      const { error } = await service.rpc("auth_lock_revoke_sessions", { p_user_id: id });
      return error ? { ok: false, error: error.message } : { ok: true };
    },
    async audit(entry) {
      const { data: actor } = await service.rpc("effective_actor_uuid", { p_uid: callerId });
      await service.from("audit_log").insert({
        actor_id: (actor as string | null) ?? callerId,
        source: "user",
        event_category: "security",
        action: "mfa_reset",
        entity_type: "user_profile",
        entity_id: entry.target,
        field_changes: { removed: entry.removed, sessions_ended: entry.sessions_ended, result: entry.result },
      });
    },
  };
}
