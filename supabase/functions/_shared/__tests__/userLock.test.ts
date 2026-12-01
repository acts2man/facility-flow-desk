import { describe, it, expect } from "vitest";
import {
  OWNER_USER_ID, OWNER_EMAIL, LOCK_BAN_DURATION, UNLOCK_BAN_DURATION,
  runLock, runUnlock, planRetry, parseRequest, isOwner, isFuture, userMessage,
  type LockDeps, type ProfileRow, type LockAction,
} from "../userLock";

// ── A fake WORLD that models the database the function works against ─────────
// One user. It models: is_active, the Auth ban, sessions, and the
// auth_lock_request ROWS including what the real trigger does on every
// is_active change (supersede every open row, queue one pending row for the new
// state) and what the real closeRequests does (update open rows of that action;
// a `failed` close with no open row inserts a failed row). Assertions are made on
// the FINAL ROWS, not on a log of calls.
type Row = { action: LockAction; status: "pending" | "failed" | "done" | "superseded" };
type Fail = Partial<Record<
  "flipDown" | "flipUp" | "flipDownLost" | "ban" | "banLost" | "unban" | "revoke" | "verifyRead" | "reban", true>
>;

const NOW = Date.parse("2026-11-23T20:00:00Z");
const FUTURE_BAN = "2126-11-23T20:00:00Z";

function world(o: {
  id?: string; email?: string; role?: string; is_active?: boolean;
  banned_until?: string | null; isAdmin?: boolean; others?: number;
  fail?: Fail; dbRefusal?: string;
  failReadN?: number;                    // fail exactly the Nth Auth read
  profileThrowsAtRead?: number;          // getProfile throws on its Nth call
  afterFlip?: (w: ReturnType<typeof makeState>, value: boolean) => void;   // another admin acts right after our flip
  beforeFinalProfileRead?: (w: ReturnType<typeof makeState>) => void;      // another admin acts before our re-read
  unbanLeavesBan?: boolean;              // setBan('none') reports ok but the ban stays (read-back catches it)
} = {}) {
  const s = makeState(o.is_active ?? true, o.banned_until ?? null);
  const fail = o.fail ?? {};
  let authReads = 0;
  let profileReads = 0;
  let finalHookRan = false;

  const deps: LockDeps = {
    now: () => NOW,
    async getProfile(id) {
      profileReads += 1;
      if (o.profileThrowsAtRead === profileReads) throw new Error("db down");
      if (o.beforeFinalProfileRead && profileReads >= 2 && !finalHookRan) {
        finalHookRan = true;
        o.beforeFinalProfileRead(s);
      }
      return { id, email: o.email ?? "someone@example.com", role: o.role ?? "user", is_active: s.is_active } as ProfileRow;
    },
    async isAdmin() { return o.isAdmin ?? false; },
    async countOtherAdmins() { return o.others ?? 3; },
    async getBannedUntil() {
      authReads += 1;
      if (o.failReadN === authReads) return { ok: false, error: "auth read timeout" };
      if (fail.verifyRead && authReads > 1) return { ok: false, error: "auth down" };
      return { ok: true, banned_until: s.banned_until };
    },
    async setActive(_id, v) {
      s.calls.push(v ? "flipUp" : "flipDown");
      if (!v && fail.flipDown) return { ok: false, error: "db error" };
      if (v && fail.flipUp) return { ok: false, error: "db error" };
      if (!v && o.dbRefusal) return { ok: false, error: "refused", hint: o.dbRefusal };
      s.setActive(v);
      if (!v && fail.flipDownLost) return { ok: false, error: "reply lost" }; // committed, reply lost
      o.afterFlip?.(s, v);
      return { ok: true };
    },
    async setBan(_id, d) {
      s.calls.push(`ban:${d}`);
      if (d === LOCK_BAN_DURATION) {
        if (fail.ban) return { ok: false, error: "auth 500" };
        s.banned_until = FUTURE_BAN;
        if (fail.banLost) return { ok: false, error: "reply lost" };
      } else if (d === UNLOCK_BAN_DURATION) {
        if (fail.unban) return { ok: false, error: "auth 500" };
        if (!o.unbanLeavesBan) s.banned_until = null;
      } else {
        // an equivalent ban restored as "<n>h"
        if (fail.reban) return { ok: false, error: "auth 500" };
        s.banned_until = new Date(NOW + parseInt(d, 10) * 3_600_000).toISOString();
      }
      return { ok: true, banned_until: s.banned_until };
    },
    async revokeSessions() {
      s.calls.push("revoke");
      if (fail.revoke) return { ok: false, error: "rpc failed" };
      s.sessions = 0;
      return { ok: true, detail: { sessions_deleted: 3 } };
    },
    async closeRequests(_id, action, status) { s.close(action, status); },
  };
  return { s, deps, id: o.id ?? "11111111-1111-4111-8111-111111111111" };
}

function makeState(isActive: boolean, banned: string | null) {
  const s = {
    is_active: isActive,
    banned_until: banned,
    sessions: 3,
    calls: [] as string[],
    rows: [] as Row[],
    /** What the real trigger does when is_active changes. */
    setActive(v: boolean) {
      if (v === s.is_active) return;
      s.is_active = v;
      for (const r of s.rows) if (r.status === "pending" || r.status === "failed") r.status = "superseded";
      s.rows.push({ action: v ? "unlock" : "lock", status: "pending" });
    },
    /** What the real closeRequests does. */
    close(action: LockAction, status: "done" | "failed" | "superseded") {
      const open = s.rows.filter((r) => r.action === action && (r.status === "pending" || r.status === "failed"));
      for (const r of open) r.status = status;
      if (open.length === 0 && status === "failed") s.rows.push({ action, status: "failed" });
    },
    get open() { return s.rows.filter((r) => r.status === "pending" || r.status === "failed").map((r) => `${r.action}:${r.status}`); },
    get all() { return s.rows.map((r) => `${r.action}:${r.status}`); },
    /** Another administrator completes a whole LOCK of this user. */
    otherAdminLocks() {
      s.setActive(false);
      s.banned_until = FUTURE_BAN; s.sessions = 0;
      s.close("lock", "done");
    },
    /** Another administrator completes a whole UNLOCK of this user. */
    otherAdminUnlocks() {
      s.setActive(true);
      s.banned_until = null;
      s.close("unlock", "done");
    },
  };
  return s;
}

describe("lock: success", () => {
  it("flips, bans 876000h, ends sessions, reads back, closes the request - in that order", async () => {
    const w = world();
    const r = await runLock(w.id, w.deps);
    expect(r).toMatchObject({ ok: true, action: "lock", is_active: false });
    expect(w.s.calls).toEqual(["flipDown", `ban:${LOCK_BAN_DURATION}`, "revoke"]);
    expect(w.s.banned_until).toBe(FUTURE_BAN);
    expect(w.s.sessions).toBe(0);
    expect(w.s.all).toEqual(["lock:done"]);
    expect(w.s.open).toEqual([]);
  });
  it("success is reported only after banned_until is read back as a future date", async () => {
    const w = world();
    const r = await runLock(w.id, w.deps);
    expect(r.ok && isFuture(r.banned_until, NOW)).toBe(true);
  });
});

describe("lock: refusals change nothing (banned_until never touched)", () => {
  it("the owner by id", async () => {
    const w = world({ id: OWNER_USER_ID });
    expect(await runLock(w.id, w.deps)).toMatchObject({ ok: false, code: "owner_account" });
    expect(w.s.calls).toEqual([]);
    expect(w.s.is_active).toBe(true);
    expect(w.s.rows).toEqual([]);
  });
  it("the owner by email, any case and padding", async () => {
    const w = world({ email: `  ${OWNER_EMAIL.toUpperCase()} ` });
    expect(await runLock(w.id, w.deps)).toMatchObject({ ok: false, code: "owner_account" });
    expect(w.s.calls).toEqual([]);
  });
  it("the last active administrator (early check)", async () => {
    const w = world({ isAdmin: true, others: 0 });
    expect(await runLock(w.id, w.deps)).toMatchObject({ ok: false, code: "last_administrator", rolled_back: false, partial: false });
    expect(w.s.calls).toEqual([]);
    expect(w.s.is_active).toBe(true);
    expect(w.s.banned_until).toBeNull();
  });
  it("the last administrator refused by the DATABASE trigger even if the early check passed", async () => {
    const w = world({ isAdmin: true, others: 1, dbRefusal: "last_active_administrator" });
    expect(await runLock(w.id, w.deps)).toMatchObject({ ok: false, code: "last_administrator" });
    expect(w.s.calls).toEqual(["flipDown"]);
    expect(w.s.banned_until).toBeNull();
  });
  it("a non-administrator target is never held back by the administrator count", async () => {
    const w = world({ isAdmin: false, others: 0 });
    expect(await runLock(w.id, w.deps)).toMatchObject({ ok: true });
  });
  it("an unreadable Auth user refuses before anything changes", async () => {
    const w = world({ fail: { verifyRead: true }, failReadN: 1 });
    expect(await runLock(w.id, w.deps)).toMatchObject({ ok: false, code: "auth_read_failed" });
    expect(w.s.calls).toEqual([]);
  });
});

describe("lock: BOTH failure orders, asserted on the final rows", () => {
  it("flip fails -> the ban is never attempted; nothing changed", async () => {
    const w = world({ fail: { flipDown: true } });
    const r = await runLock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, code: "flip_failed", partial: false });
    expect(w.s.calls).toEqual(["flipDown"]);
    expect(w.s.is_active).toBe(true);
    expect(w.s.banned_until).toBeNull();
    expect(r.ok === false && r.message).toBe("Could not lock this login. No change was made.");
  });

  it("flip succeeds, ban fails -> flipped back, ban lifted and READ BACK, queue honest", async () => {
    const w = world({ fail: { ban: true } });
    const r = await runLock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, code: "ban_failed", rolled_back: true, partial: false });
    expect(w.s.is_active).toBe(true);
    expect(w.s.banned_until).toBeNull();
    expect(w.s.all).toEqual(["lock:superseded", "unlock:done"]);
    expect(w.s.open).toEqual([]);
  });

  it("flip succeeds, ban fails, flip-back ALSO fails -> stays deactivated; an OPEN lock row; message says deactivated", async () => {
    const w = world({ fail: { ban: true, flipUp: true } });
    const r = await runLock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, code: "ban_failed", rolled_back: false, partial: true, queued: "lock" });
    expect(w.s.is_active).toBe(false);
    expect(w.s.open).toEqual(["lock:failed"]);
    expect(r.ok === false && r.message).toMatch(/deactivated, but its sign-in could not be locked/);
  });

  it("flip back works but the ban CANNOT be lifted -> active + banned, an open failed UNLOCK row, message says so", async () => {
    const w = world({ fail: { ban: true, unban: true } });
    const r = await runLock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, partial: true, queued: "unlock" });
    expect(w.s.is_active).toBe(true);
    expect(w.s.open).toEqual(["unlock:failed"]);
    expect(r.ok === false && r.message).toMatch(/active, but its sign-in could not be unlocked/);
  });

  it("ban succeeds, sessions cannot be ended -> full rollback (flipped back, ban lifted)", async () => {
    const w = world({ fail: { revoke: true } });
    const r = await runLock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, code: "revoke_failed", rolled_back: true });
    expect(w.s.is_active).toBe(true);
    expect(w.s.banned_until).toBeNull();
    expect(w.s.open).toEqual([]);
  });

  it("ban succeeds, read-back fails -> treated as unconfirmed and rolled back", async () => {
    const w = world({ fail: { verifyRead: true } });
    expect(await runLock(w.id, w.deps)).toMatchObject({ ok: false, code: "verify_failed" });
    expect(w.s.is_active).toBe(true);
  });

  it("the unban during a rollback is READ BACK: if the ban is still there the unlock stays open and failed", async () => {
    const w = world({ fail: { revoke: true }, unbanLeavesBan: true });
    const r = await runLock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, partial: true, queued: "unlock" });
    expect(w.s.open).toEqual(["unlock:failed"]);
    expect(w.s.all).not.toContain("unlock:done");
  });
});

describe("lock rollback and an EARLIER ban", () => {
  it("a LIVE earlier ban is RESTORED (not left at 100 years) and the queued unlock is superseded, not 'done'", async () => {
    const original = new Date(NOW + 10 * 3_600_000).toISOString();     // 10 hours left
    const w = world({ banned_until: original, fail: { revoke: true } });
    const r = await runLock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, code: "revoke_failed", rolled_back: true });
    expect(w.s.is_active).toBe(true);
    const restored = Date.parse(w.s.banned_until as string);
    expect(restored).toBeGreaterThanOrEqual(Date.parse(original));            // never shorter
    expect(restored - Date.parse(original)).toBeLessThanOrEqual(3_600_000);   // rounded up by < 1 hour
    expect(restored).toBeLessThan(Date.parse(FUTURE_BAN));                    // not the 100-year ban
    expect(w.s.all).toEqual(["lock:superseded", "unlock:superseded"]);
    expect(w.s.all).not.toContain("unlock:done");
  });
  it("if the earlier ban cannot be restored, the result is partial and an unlock row stays open", async () => {
    const w = world({ banned_until: new Date(NOW + 10 * 3_600_000).toISOString(), fail: { revoke: true, reban: true } });
    const r = await runLock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, partial: true, queued: "unlock" });
    expect(w.s.open).toEqual(["unlock:failed"]);
  });
  it("an EXPIRED earlier ban is not live: the rollback lifts our ban", async () => {
    const w = world({ banned_until: "2020-01-01T00:00:00Z", fail: { revoke: true } });
    expect(await runLock(w.id, w.deps)).toMatchObject({ ok: false, code: "revoke_failed", rolled_back: true });
    expect(w.s.banned_until).toBeNull();
    expect(w.s.is_active).toBe(true);
  });
});

describe("lock: retry of an already-inactive account", () => {
  it("re-applies the ban and ends sessions without flipping", async () => {
    const w = world({ is_active: false });
    w.s.rows.push({ action: "lock", status: "failed" });
    expect(await runLock(w.id, w.deps)).toMatchObject({ ok: true });
    expect(w.s.calls).not.toContain("flipDown");
    expect(w.s.sessions).toBe(0);
    expect(w.s.all).toEqual(["lock:done"]);
  });
  it("a plain ban failure changes nothing and leaves the lock open", async () => {
    const w = world({ is_active: false, fail: { ban: true } });
    w.s.rows.push({ action: "lock", status: "pending" });
    const r = await runLock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, code: "ban_failed", partial: false });
    expect(w.s.is_active).toBe(false);
    expect(w.s.open).toEqual(["lock:failed"]);
  });
  it("a ban that WAS applied but whose revoke failed is NOT reported as 'No change was made'", async () => {
    const w = world({ is_active: false, fail: { revoke: true } });
    w.s.rows.push({ action: "lock", status: "pending" });
    const r = await runLock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, code: "revoke_failed", partial: true, queued: "lock" });
    expect(r.ok === false && r.message).not.toMatch(/No change was made/);
    expect(w.s.is_active).toBe(false);
    expect(w.s.open).toEqual(["lock:failed"]);
  });
});

describe("unlock", () => {
  it("flips active, lifts the ban with ban_duration none ONLY, reads back null", async () => {
    const w = world({ is_active: false, banned_until: FUTURE_BAN });
    const r = await runUnlock(w.id, w.deps);
    expect(r).toMatchObject({ ok: true, action: "unlock", is_active: true, banned_until: null });
    expect(w.s.calls).toEqual(["flipUp", `ban:${UNLOCK_BAN_DURATION}`]);
    expect(w.s.all).toEqual(["unlock:done"]);
  });
  it("flip fails -> the ban is untouched", async () => {
    const w = world({ is_active: false, banned_until: FUTURE_BAN, fail: { flipUp: true } });
    expect(await runUnlock(w.id, w.deps)).toMatchObject({ ok: false, code: "flip_failed" });
    expect(w.s.calls).toEqual(["flipUp"]);
    expect(w.s.banned_until).toBe(FUTURE_BAN);
  });
  it("flip succeeds, unban fails -> flipped back and STILL locked (ban re-applied), lock row done", async () => {
    const w = world({ is_active: false, banned_until: FUTURE_BAN, fail: { unban: true } });
    const r = await runUnlock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, code: "ban_failed", rolled_back: true });
    expect(w.s.is_active).toBe(false);
    expect(isFuture(w.s.banned_until, NOW)).toBe(true);
    expect(w.s.open).toEqual([]);
    expect(w.s.all.at(-1)).toBe("lock:done");
  });
  it("UNBAN TOOK EFFECT but the read-back failed -> the lock is RE-APPLIED and verified; never left deactivated + unbanned", async () => {
    const w = world({ is_active: false, banned_until: FUTURE_BAN, failReadN: 2 });
    const r = await runUnlock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, code: "verify_failed", rolled_back: true });
    expect(w.s.is_active).toBe(false);
    expect(isFuture(w.s.banned_until, NOW)).toBe(true);
    expect(w.s.sessions).toBe(0);
    expect(w.s.open).toEqual([]);
    expect(w.s.all.at(-1)).toBe("lock:done");
  });
  it("if the lock cannot be re-applied: deactivated, an OPEN failed LOCK row (auto-retried), message says deactivated", async () => {
    const w = world({ is_active: false, banned_until: FUTURE_BAN, failReadN: 2 });
    const orig = w.deps.setBan;
    w.deps.setBan = async (id, d) => (d === LOCK_BAN_DURATION ? { ok: false, error: "auth 500" } : orig(id, d));
    const r = await runUnlock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, partial: true, queued: "lock" });
    expect(w.s.is_active).toBe(false);
    expect(w.s.open).toEqual(["lock:failed"]);
    expect(r.ok === false && r.message).toMatch(/deactivated, but its sign-in could not be locked/);
  });
  it("flip succeeds, unban fails, flip-back fails -> active but banned (cannot sign in), an OPEN failed UNLOCK row", async () => {
    const w = world({ is_active: false, banned_until: FUTURE_BAN, fail: { unban: true } });
    const orig = w.deps.setActive;
    w.deps.setActive = async (id, v) => (v === false ? { ok: false, error: "db" } : orig(id, v));
    const r = await runUnlock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, partial: true, queued: "unlock" });
    expect(isFuture(w.s.banned_until, NOW)).toBe(true);
    expect(w.s.open).toEqual(["unlock:failed"]);
    expect(r.ok === false && r.message).toMatch(/active, but its sign-in could not be unlocked/);
  });
  it("a ban that is not actually cleared on read-back is never reported as success", async () => {
    const w = world({ is_active: false, banned_until: FUTURE_BAN, unbanLeavesBan: true });
    expect(await runUnlock(w.id, w.deps)).toMatchObject({ ok: false, code: "verify_failed" });
    expect(w.s.is_active).toBe(false);
    expect(isFuture(w.s.banned_until, NOW)).toBe(true);
  });
  it("lock and unlock never touch anything but is_active, the ban and the request rows", () => {
    expect(Object.keys(world().deps).sort())
      .toEqual(["closeRequests", "countOtherAdmins", "getBannedUntil", "getProfile", "isAdmin", "now", "revokeSessions", "setActive", "setBan"]);
  });
});

describe("two administrators on the same user: the queue always ends up honest", () => {
  it("RACE (review #1): A unlocks a banned person while B locks them in between -> deactivated, UNBANNED by A's late unban, but an OPEN failed lock row exists", async () => {
    const w = world({ is_active: false, banned_until: FUTURE_BAN, afterFlip: (st, v) => { if (v) st.otherAdminLocks(); } });
    const r = await runUnlock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, code: "verify_failed", partial: true, queued: "lock" });
    expect(w.s.is_active).toBe(false);
    expect(w.s.banned_until).toBeNull();                       // the hole...
    expect(w.s.open).toEqual(["lock:failed"]);                 // ...but it is in the queue
    // the page-load sweep (lock retry) closes it
    const sweep = await runLock(w.id, w.deps);
    expect(sweep).toMatchObject({ ok: true });
    expect(isFuture(w.s.banned_until, NOW)).toBe(true);
    expect(w.s.open).toEqual([]);
  });
  it("mirror: A locks while B unlocks in between -> active + banned (fails closed), an OPEN failed unlock row for an administrator to click", async () => {
    const w = world({ afterFlip: (st, v) => { if (!v) st.otherAdminUnlocks(); } });
    const r = await runLock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, code: "verify_failed", partial: true, queued: "unlock" });
    expect(w.s.is_active).toBe(true);
    expect(isFuture(w.s.banned_until, NOW)).toBe(true);
    expect(w.s.open).toEqual(["unlock:failed"]);
  });
  it("another administrator acts between our read-back and our final re-read (lock) -> not reported as success", async () => {
    const w = world({ beforeFinalProfileRead: (st) => st.otherAdminUnlocks() });
    const r = await runLock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, partial: true });
    expect(w.s.open.length).toBeGreaterThan(0);
  });
  it("another administrator acts before our final re-read (unlock) -> not reported as success; the new lock stays honest", async () => {
    const w = world({ is_active: false, banned_until: FUTURE_BAN, beforeFinalProfileRead: (st) => st.otherAdminLocks() });
    const r = await runUnlock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, partial: true, queued: "lock" });
    expect(w.s.open).toEqual(["lock:failed"]);
  });
});

describe("ambiguous errors are not reported as 'no change'", () => {
  it("the flip COMMITTED but its reply was lost -> carried on as a success", async () => {
    const w = world({ fail: { flipDownLost: true } });
    expect(await runLock(w.id, w.deps)).toMatchObject({ ok: true });
    expect(w.s.is_active).toBe(false);
    expect(isFuture(w.s.banned_until, NOW)).toBe(true);
  });
  it("the flip failed and did NOT commit -> flip_failed, nothing changed", async () => {
    const w = world({ fail: { flipDown: true } });
    expect(await runLock(w.id, w.deps)).toMatchObject({ ok: false, code: "flip_failed", partial: false });
    expect(w.s.is_active).toBe(true);
  });
  it("the flip error cannot be checked (the read-back throws) -> partial, with an open lock row", async () => {
    const w = world({ fail: { flipDownLost: true }, profileThrowsAtRead: 2 });
    const r = await runLock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, partial: true, queued: "lock" });
    expect(w.s.open).toContain("lock:failed");
  });
  it("the final re-read throws -> never a success; an OPEN lock row (fail closed)", async () => {
    const w = world({ profileThrowsAtRead: 2 });
    const r = await runLock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, partial: true, queued: "lock" });
    expect(w.s.open).toEqual(["lock:failed"]);
  });
  it("the ban was applied but its reply was lost -> rolled back cleanly", async () => {
    const w = world({ fail: { banLost: true } });
    const r = await runLock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, code: "ban_failed", rolled_back: true });
    expect(w.s.is_active).toBe(true);
    expect(w.s.banned_until).toBeNull();
  });
});

describe("retry rules: a lock is retried automatically, an unlock never is", () => {
  const req = (action: LockAction, status = "pending") => ({ id: "r", user_id: "u", action, status });
  const prof = (is_active: boolean): ProfileRow => ({ id: "u", email: "a@b.c", role: "user", is_active });
  it("locks run while the profile still matches; anything else is stale", () => {
    expect(planRetry(req("lock"), prof(false))).toBe("run");
    expect(planRetry(req("lock", "failed"), prof(false))).toBe("run");
    expect(planRetry(req("lock"), prof(true))).toBe("stale");
    expect(planRetry(req("lock", "done"), prof(false))).toBe("stale");
    expect(planRetry(req("lock"), null)).toBe("stale");
  });
  it("a PENDING unlock (what a SQL-made reactivation leaves) is never run, even if someone passes confirm", () => {
    expect(planRetry(req("unlock", "pending"), prof(true))).toBe("needs_click");
    expect(planRetry(req("unlock", "pending"), prof(true), { confirmUnlock: true })).toBe("needs_click");
  });
  it("a FAILED unlock needs the administrator's click", () => {
    expect(planRetry(req("unlock", "failed"), prof(true))).toBe("needs_click");
    expect(planRetry(req("unlock", "failed"), prof(true), { confirmUnlock: false })).toBe("needs_click");
    expect(planRetry(req("unlock", "failed"), prof(true), { confirmUnlock: true })).toBe("run");
  });
  it("an unlock for a user who is deactivated again is stale", () => {
    expect(planRetry(req("unlock", "failed"), prof(false), { confirmUnlock: true })).toBe("stale");
  });
  it("a SQL reactivation leaves a pending unlock row; the world never unbans on its own", () => {
    const s = makeState(false, FUTURE_BAN);
    s.setActive(true); // direct SQL: the trigger queues a pending unlock row
    expect(s.open).toEqual(["unlock:pending"]);
    const row = { id: "r", user_id: "u", action: "unlock" as const, status: "pending" };
    expect(planRetry(row, { id: "u", email: null, role: null, is_active: true })).toBe("needs_click");
    expect(s.banned_until).toBe(FUTURE_BAN);
  });
});

describe("request parsing and messages", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  it("parses the four request shapes and the unlock confirmation flag", () => {
    expect(parseRequest({ action: "lock", user_id: id })).toEqual({ kind: "set", action: "lock", user_id: id });
    expect(parseRequest({ action: "unlock", user_id: id }).kind).toBe("set");
    expect(parseRequest({ action: "list_pending" }).kind).toBe("list_pending");
    expect(parseRequest({ action: "retry", request_id: id })).toEqual({ kind: "retry", request_id: id, confirm_unlock: false });
    expect(parseRequest({ action: "retry", request_id: id, confirm_unlock: true })).toEqual({ kind: "retry", request_id: id, confirm_unlock: true });
    expect(parseRequest({ action: "retry", request_id: id, confirm_unlock: "true" })).toMatchObject({ confirm_unlock: false });
    expect(parseRequest({ action: "lock", user_id: "x" }).kind).toBe("invalid");
    expect(parseRequest({ action: "delete", user_id: id }).kind).toBe("invalid");
    expect(parseRequest(null).kind).toBe("invalid");
  });
  it("isOwner matches id or email only", () => {
    expect(isOwner({ id: OWNER_USER_ID })).toBe(true);
    expect(isOwner({ email: " Troy@ReputationGuardians.net " })).toBe(true);
    expect(isOwner({ id: "x", email: "troy@other.net" })).toBe(false);
  });
  it("a partial message describes the request that is actually queued", () => {
    expect(userMessage("lock", "ban_failed", true, "lock")).toMatch(/deactivated, but its sign-in could not be locked/);
    expect(userMessage("lock", "ban_failed", true, "unlock")).toMatch(/active, but its sign-in could not be unlocked/);
    expect(userMessage("lock", "ban_failed", false)).toBe("Could not lock this login. No change was made.");
  });
});
