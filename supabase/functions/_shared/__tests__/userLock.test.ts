import { describe, it, expect } from "vitest";
import {
  OWNER_USER_ID, OWNER_EMAIL, LOCK_BAN_DURATION, UNLOCK_BAN_DURATION,
  runLock, runUnlock, planRetry, parseRequest, isOwner, isFuture,
  type LockDeps, type ProfileRow,
} from "../userLock";

// A tiny world: one user's profile + Auth ban state, a call log, and a way to
// make any single step fail. The point is to pin ORDER and the end state of
// every failure, not to re-test the SDK.
type Fail = Partial<Record<"getProfile" | "getBan" | "flipDown" | "flipUp" | "ban" | "unban" | "revoke" | "verifyRead", true>>;

function world(o: {
  id?: string; email?: string; role?: string; is_active?: boolean;
  banned_until?: string | null; isAdmin?: boolean; others?: number;
  fail?: Fail; dbRefusal?: string; verifyReturnsNull?: boolean;
  failReadN?: number;            // fail exactly the Nth Auth read
  flipAfterVerifyTo?: boolean;   // another admin flips is_active after the read-back
  unbanThenReadFails?: boolean;  // setBan('none') takes effect, but is reported/read back as failure
} = {}) {
  const NOW = Date.parse("2026-11-23T20:00:00Z");
  const s = {
    is_active: o.is_active ?? true,
    banned_until: o.banned_until ?? null as string | null,
    sessions: 3,
    calls: [] as string[],
    requests: [] as string[],
  };
  const fail = o.fail ?? {};
  let reads = 0;
  const deps: LockDeps = {
    now: () => NOW,
    async getProfile(id) {
      s.calls.push("getProfile");
      if (o.flipAfterVerifyTo !== undefined && reads >= 2) s.is_active = o.flipAfterVerifyTo;
      return { id, email: o.email ?? "someone@example.com", role: o.role ?? "user", is_active: s.is_active } as ProfileRow;
    },
    async isAdmin() { return o.isAdmin ?? false; },
    async countOtherAdmins() { s.calls.push("countOtherAdmins"); return o.others ?? 3; },
    async getBannedUntil() {
      reads += 1;
      s.calls.push("getBan");
      if (o.failReadN === reads) return { ok: false, error: "auth read timeout" };
      if (fail.getBan && reads === 1) return { ok: false, error: "auth down" };
      if (fail.verifyRead && reads > 1) return { ok: false, error: "auth down" };
      return { ok: true, banned_until: s.banned_until };
    },
    async setActive(_id, v) {
      s.calls.push(v ? "flipUp" : "flipDown");
      if (!v && fail.flipDown) return { ok: false, error: "db error" };
      if (v && fail.flipUp) return { ok: false, error: "db error" };
      if (!v && o.dbRefusal) return { ok: false, error: "refused", hint: o.dbRefusal };
      s.is_active = v;
      return { ok: true };
    },
    async setBan(_id, d) {
      s.calls.push(`ban:${d}`);
      if (d === LOCK_BAN_DURATION) {
        if (fail.ban) return { ok: false, error: "auth 500" };
        s.banned_until = "2126-11-23T20:00:00Z";
      } else {
        if (fail.unban) return { ok: false, error: "auth 500" };
        s.banned_until = o.verifyReturnsNull ? "2126-01-01T00:00:00Z" : null;
      }
      return { ok: true, banned_until: s.banned_until };
    },
    async revokeSessions() {
      s.calls.push("revoke");
      if (fail.revoke) return { ok: false, error: "rpc failed" };
      s.sessions = 0;
      return { ok: true, detail: { sessions_deleted: 3 } };
    },
    async closeRequests(_id, action, status) { s.requests.push(`${action}:${status}`); },
  };
  return { s, deps, id: o.id ?? "11111111-1111-4111-8111-111111111111" };
}

describe("lock: success", () => {
  it("flips, bans 876000h, ends sessions, reads back, closes the request - in that order", async () => {
    const w = world();
    const r = await runLock(w.id, w.deps);
    expect(r).toMatchObject({ ok: true, action: "lock", is_active: false });
    expect(w.s.calls.filter((c) => c !== "getProfile"))
      .toEqual(["getBan", "flipDown", `ban:${LOCK_BAN_DURATION}`, "revoke", "getBan"]);
    expect(w.s.banned_until).toBe("2126-11-23T20:00:00Z");
    expect(w.s.sessions).toBe(0);
    expect(w.s.requests).toEqual(["lock:done"]);
  });
  it("success is reported only after banned_until is read back as a future date", async () => {
    const w = world();
    const r = await runLock(w.id, w.deps);
    expect(r.ok && isFuture(r.banned_until, Date.parse("2026-11-23T20:00:00Z"))).toBe(true);
  });
});

describe("lock: refusals change nothing (banned_until never touched)", () => {
  it("the owner by id", async () => {
    const w = world({ id: OWNER_USER_ID });
    const r = await runLock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, code: "owner_account" });
    expect(w.s.calls.some((c) => c.startsWith("ban:") || c === "flipDown" || c === "revoke")).toBe(false);
    expect(w.s.is_active).toBe(true);
  });
  it("the owner by email, any case", async () => {
    const w = world({ email: OWNER_EMAIL.toUpperCase() });
    expect(await runLock(w.id, w.deps)).toMatchObject({ ok: false, code: "owner_account" });
    expect(w.s.calls.some((c) => c.startsWith("ban:"))).toBe(false);
  });
  it("the last active administrator (early check)", async () => {
    const w = world({ isAdmin: true, others: 0 });
    const r = await runLock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, code: "last_administrator", rolled_back: false, partial: false });
    expect(w.s.calls.some((c) => c.startsWith("ban:") || c === "flipDown")).toBe(false);
    expect(w.s.is_active).toBe(true);
    expect(w.s.banned_until).toBeNull();
  });
  it("the last administrator refused by the DATABASE trigger even if the early check passed", async () => {
    const w = world({ isAdmin: true, others: 1, dbRefusal: "last_active_administrator" });
    expect(await runLock(w.id, w.deps)).toMatchObject({ ok: false, code: "last_administrator" });
    expect(w.s.calls.some((c) => c.startsWith("ban:"))).toBe(false);
    expect(w.s.banned_until).toBeNull();
  });
  it("a non-administrator target is never held back by the administrator count", async () => {
    const w = world({ isAdmin: false, others: 0 });
    expect(await runLock(w.id, w.deps)).toMatchObject({ ok: true });
  });
  it("an unreadable Auth user refuses before anything changes", async () => {
    const w = world({ fail: { getBan: true } });
    expect(await runLock(w.id, w.deps)).toMatchObject({ ok: false, code: "auth_read_failed" });
    expect(w.s.calls).not.toContain("flipDown");
  });
});

describe("lock: BOTH failure orders", () => {
  it("flip fails -> the ban is never attempted; nothing changed", async () => {
    const w = world({ fail: { flipDown: true } });
    const r = await runLock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, code: "flip_failed" });
    expect(w.s.calls.some((c) => c.startsWith("ban:"))).toBe(false);
    expect(w.s.is_active).toBe(true);
    expect(w.s.banned_until).toBeNull();
    expect(r.ok === false && r.message).toBe("Could not lock this login. No change was made.");
  });

  it("flip succeeds, ban fails -> is_active is flipped back and any ban is lifted", async () => {
    const w = world({ fail: { ban: true } });
    const r = await runLock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, code: "ban_failed", rolled_back: true, partial: false });
    expect(w.s.calls).toEqual(expect.arrayContaining(["flipDown", `ban:${LOCK_BAN_DURATION}`, "flipUp", `ban:${UNLOCK_BAN_DURATION}`]));
    expect(w.s.is_active).toBe(true);
    expect(w.s.banned_until).toBeNull();
    expect(w.s.requests).toEqual(["unlock:done"]);
  });

  it("flip succeeds, ban fails, flip-back ALSO fails -> stays deactivated, reported as partial, request left failed", async () => {
    const w = world({ fail: { ban: true, flipUp: true } });
    const r = await runLock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, code: "ban_failed", rolled_back: false, partial: true });
    expect(w.s.is_active).toBe(false);
    expect(w.s.requests).toEqual(["lock:failed"]);
    expect(r.ok === false && r.message).toMatch(/partly applied/);
  });

  it("ban succeeds, sessions cannot be ended -> full rollback: flipped back and the ban lifted", async () => {
    const w = world({ fail: { revoke: true } });
    const r = await runLock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, code: "revoke_failed", rolled_back: true });
    expect(w.s.is_active).toBe(true);
    expect(w.s.banned_until).toBeNull();
  });

  it("ban succeeds, read-back fails -> treated as unconfirmed and rolled back", async () => {
    const w = world({ fail: { verifyRead: true } });
    expect(await runLock(w.id, w.deps)).toMatchObject({ ok: false, code: "verify_failed", rolled_back: true });
    expect(w.s.is_active).toBe(true);
    expect(w.s.banned_until).toBeNull();
  });

  it("a ban that existed BEFORE the attempt is never lifted by a rollback", async () => {
    const w = world({ banned_until: "2126-10-15T17:00:00Z", fail: { revoke: true } });
    await runLock(w.id, w.deps);
    expect(w.s.banned_until).not.toBeNull();
    expect(w.s.calls).not.toContain(`ban:${UNLOCK_BAN_DURATION}`);
  });
});

describe("lock: retry of an already-inactive account", () => {
  it("re-applies the ban and ends sessions without flipping", async () => {
    const w = world({ is_active: false });
    expect(await runLock(w.id, w.deps)).toMatchObject({ ok: true });
    expect(w.s.calls).not.toContain("flipDown");
    expect(w.s.sessions).toBe(0);
  });
  it("a failed retry changes nothing else and leaves the request failed", async () => {
    const w = world({ is_active: false, fail: { ban: true } });
    const r = await runLock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, code: "ban_failed" });
    expect(w.s.is_active).toBe(false);
    expect(w.s.calls).not.toContain("flipUp");
    expect(w.s.requests).toEqual(["lock:failed"]);
  });
});

describe("unlock", () => {
  it("flips active, lifts the ban with ban_duration none ONLY, reads back null", async () => {
    const w = world({ is_active: false, banned_until: "2126-11-23T20:00:00Z" });
    const r = await runUnlock(w.id, w.deps);
    expect(r).toMatchObject({ ok: true, action: "unlock", is_active: true, banned_until: null });
    expect(w.s.calls.filter((c) => c.startsWith("ban:"))).toEqual([`ban:${UNLOCK_BAN_DURATION}`]);
    expect(w.s.calls).not.toContain("revoke");
  });
  it("flip fails -> the ban is untouched", async () => {
    const w = world({ is_active: false, banned_until: "2126-11-23T20:00:00Z", fail: { flipUp: true } });
    expect(await runUnlock(w.id, w.deps)).toMatchObject({ ok: false, code: "flip_failed" });
    expect(w.s.calls.some((c) => c.startsWith("ban:"))).toBe(false);
    expect(w.s.banned_until).toBe("2126-11-23T20:00:00Z");
  });
  it("flip succeeds, unban fails -> is_active flipped back; still locked", async () => {
    const w = world({ is_active: false, banned_until: "2126-11-23T20:00:00Z", fail: { unban: true } });
    const r = await runUnlock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, code: "ban_failed", rolled_back: true });
    expect(w.s.is_active).toBe(false);
    expect(w.s.banned_until).toBe("2126-11-23T20:00:00Z");
  });
  it("flip succeeds, unban fails, flip-back fails -> active in the app but still banned (cannot sign in), partial", async () => {
    const w = world({ is_active: false, banned_until: "2126-11-23T20:00:00Z", fail: { unban: true } });
    // make the flip back (down) fail too
    const orig = w.deps.setActive;
    w.deps.setActive = async (id, v) => (v === false ? { ok: false, error: "db" } : orig(id, v));
    const r = await runUnlock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, partial: true });
    expect(w.s.banned_until).not.toBeNull();
    expect(w.s.requests).toEqual(["unlock:failed"]);
  });
  it("ban not actually cleared on read-back -> rolled back, not reported as success", async () => {
    const w = world({ is_active: false, banned_until: "2126-11-23T20:00:00Z", verifyReturnsNull: true });
    expect(await runUnlock(w.id, w.deps)).toMatchObject({ ok: false, code: "verify_failed" });
  });
  it("lock and unlock never touch anything but is_active and the ban", () => {
    // The dependency surface has no role / tab_access / department writer at all.
    const keys = Object.keys(world().deps).sort();
    expect(keys).toEqual(["closeRequests", "countOtherAdmins", "getBannedUntil", "getProfile", "isAdmin", "now", "revokeSessions", "setActive", "setBan"]);
  });
});

describe("retry planning and request parsing", () => {
  const req = (action: "lock" | "unlock", status = "pending") => ({ id: "r", user_id: "u", action, status });
  const prof = (is_active: boolean): ProfileRow => ({ id: "u", email: "a@b.c", role: "user", is_active });
  it("retries only while the profile still matches the request", () => {
    expect(planRetry(req("lock"), prof(false))).toBe("run");
    expect(planRetry(req("lock", "failed"), prof(false))).toBe("run");
    expect(planRetry(req("lock"), prof(true))).toBe("stale");
    expect(planRetry(req("unlock"), prof(true))).toBe("run");
    expect(planRetry(req("unlock"), prof(false))).toBe("stale");
    expect(planRetry(req("lock", "done"), prof(false))).toBe("stale");
    expect(planRetry(req("lock"), null)).toBe("stale");
  });
  it("parses the four request shapes and rejects the rest", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    expect(parseRequest({ action: "lock", user_id: id })).toEqual({ kind: "set", action: "lock", user_id: id });
    expect(parseRequest({ action: "unlock", user_id: id }).kind).toBe("set");
    expect(parseRequest({ action: "list_pending" }).kind).toBe("list_pending");
    expect(parseRequest({ action: "retry", request_id: id }).kind).toBe("retry");
    expect(parseRequest({ action: "lock", user_id: "x" }).kind).toBe("invalid");
    expect(parseRequest({ action: "delete", user_id: id }).kind).toBe("invalid");
    expect(parseRequest(null).kind).toBe("invalid");
  });
  it("isOwner matches id or email only", () => {
    expect(isOwner({ id: OWNER_USER_ID })).toBe(true);
    expect(isOwner({ email: " Troy@ReputationGuardians.net " })).toBe(true);
    expect(isOwner({ id: "x", email: "troy@other.net" })).toBe(false);
  });
});

describe("review fixes: rollbacks never leave a leaver unbanned or a person banned", () => {
  it("UNLOCK: the unban took effect but the read-back failed -> the lock is RE-APPLIED and verified", async () => {
    const w = world({ is_active: false, banned_until: "2126-11-23T20:00:00Z", failReadN: 2 });
    const r = await runUnlock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, code: "verify_failed", rolled_back: true });
    expect(w.s.is_active).toBe(false);
    expect(isFuture(w.s.banned_until, Date.parse("2026-11-23T20:00:00Z"))).toBe(true); // banned again
    expect(w.s.sessions).toBe(0);
    expect(w.s.calls).toContain(`ban:${LOCK_BAN_DURATION}`);
    expect(w.s.requests).toEqual(["lock:done"]);
  });
  it("UNLOCK: if the lock cannot be re-applied the request stays FAILED and the result is partial (never 'done')", async () => {
    const w = world({ is_active: false, banned_until: "2126-11-23T20:00:00Z", failReadN: 2 });
    const orig = w.deps.setBan;
    w.deps.setBan = async (id, d) => (d === LOCK_BAN_DURATION ? { ok: false, error: "auth 500" } : orig(id, d));
    const r = await runUnlock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, partial: true });
    expect(w.s.requests).toEqual(["lock:failed"]);
    expect(w.s.requests).not.toContain("lock:done");
  });
  it("LOCK rollback lifts the ban when the ban found beforehand had already EXPIRED", async () => {
    const w = world({ banned_until: "2020-01-01T00:00:00Z", fail: { revoke: true } });
    const r = await runLock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, code: "revoke_failed", rolled_back: true });
    expect(w.s.is_active).toBe(true);
    expect(w.s.banned_until).toBeNull();
  });
  it("LOCK rollback still leaves a LIVE earlier ban alone", async () => {
    const w = world({ banned_until: "2126-10-15T17:00:00Z", fail: { revoke: true } });
    await runLock(w.id, w.deps);
    expect(w.s.banned_until).not.toBeNull();
    expect(w.s.calls).not.toContain(`ban:${UNLOCK_BAN_DURATION}`);
  });
  it("LOCK: another administrator flipped is_active during the operation -> not reported as success", async () => {
    const w = world({ flipAfterVerifyTo: true });
    const r = await runLock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, code: "verify_failed", partial: true });
    expect(w.s.requests).toEqual(["lock:failed"]);
  });
  it("UNLOCK: another administrator flipped is_active during the operation -> not reported as success", async () => {
    const w = world({ is_active: false, banned_until: "2126-11-23T20:00:00Z", flipAfterVerifyTo: false });
    const r = await runUnlock(w.id, w.deps);
    expect(r).toMatchObject({ ok: false, code: "verify_failed", partial: true });
    expect(w.s.requests).toEqual(["unlock:failed"]);
  });
});
