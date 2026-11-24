import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  LOCK_FAILED_TEXT, UNLOCK_FAILED_TEXT, PARTIAL_TEXT,
  isConfirmed, setLoginActive, applyActiveChange, sweepPendingLocks, invokeSetUserLock,
} from "@/lib/userLockClient";

const NOW = Date.parse("2026-11-23T20:00:00Z");
const FUTURE = "2126-11-23T20:00:00Z";
const USERS = [
  { id: "a", is_active: true },
  { id: "b", is_active: true },
];

describe("success is shown only when the function confirms banned_until", () => {
  it("lock needs ok + is_active false + a FUTURE banned_until", () => {
    expect(isConfirmed("lock", { ok: true, is_active: false, banned_until: FUTURE }, NOW)).toBe(true);
    expect(isConfirmed("lock", { ok: true, is_active: false, banned_until: null }, NOW)).toBe(false);
    expect(isConfirmed("lock", { ok: true, is_active: false, banned_until: "2020-01-01T00:00:00Z" }, NOW)).toBe(false);
    expect(isConfirmed("lock", { ok: true, is_active: false }, NOW)).toBe(false);
    expect(isConfirmed("lock", { ok: false, banned_until: FUTURE }, NOW)).toBe(false);
    expect(isConfirmed("lock", { ok: true, is_active: true, banned_until: FUTURE }, NOW)).toBe(false);
    expect(isConfirmed("lock", null, NOW)).toBe(false);
  });
  it("unlock needs ok + is_active true + banned_until null", () => {
    expect(isConfirmed("unlock", { ok: true, is_active: true, banned_until: null }, NOW)).toBe(true);
    expect(isConfirmed("unlock", { ok: true, is_active: true, banned_until: FUTURE }, NOW)).toBe(false);
    expect(isConfirmed("unlock", { ok: true, is_active: false, banned_until: null }, NOW)).toBe(false);
  });
});

describe("the toggle reverts on failure", () => {
  it("returns the SAME list and the exact failure text when the function errors", async () => {
    const invoke = vi.fn().mockResolvedValue({ ok: false, code: "request_failed" });
    const r = await applyActiveChange({ users: USERS, userId: "a", active: false, invoke, now: NOW });
    expect(r.ok).toBe(false);
    expect(r.users).toBe(USERS); // not even a copy: nothing moved
    expect(r.message).toBe("Could not lock this login. No change was made.");
    expect(r.message).toBe(LOCK_FAILED_TEXT);
  });
  it("a refusal keeps the function's own sentence (owner / last administrator)", async () => {
    const invoke = async () => ({ ok: false, code: "last_administrator", message: "Could not lock this login. No change was made. This is the last active administrator." });
    const r = await applyActiveChange({ users: USERS, userId: "a", active: false, invoke, now: NOW });
    expect(r.users).toBe(USERS);
    expect(r.message).toMatch(/last active administrator/);
  });
  it("an ok reply WITHOUT a banned_until is a failure, never a success", async () => {
    const invoke = async () => ({ ok: true, is_active: false, banned_until: null });
    const r = await applyActiveChange({ users: USERS, userId: "a", active: false, invoke, now: NOW });
    expect(r.ok).toBe(false);
    expect(r.users).toBe(USERS);
  });
  it("unlock failure uses the unlock wording", async () => {
    const r = await setLoginActive({ userId: "a", active: true, invoke: async () => ({ ok: false }), now: NOW });
    expect(r).toMatchObject({ ok: false, message: UNLOCK_FAILED_TEXT, partial: false });
  });
  it("a partly applied change says so instead of claiming no change was made", async () => {
    const r = await setLoginActive({ userId: "a", active: false, invoke: async () => ({ ok: false, partial: true, message: "x" }), now: NOW });
    expect(r).toMatchObject({ ok: false, partial: true, message: PARTIAL_TEXT });
    expect(r.message).not.toMatch(/No change was made/);
  });
  it("a partial result is flagged so the page re-reads the queue and the user list", async () => {
    const r = await applyActiveChange({ users: USERS, userId: "a", active: false, invoke: async () => ({ ok: false, partial: true }), now: NOW });
    expect(r).toMatchObject({ ok: false, partial: true });
    expect(r.users).toBe(USERS);
    const page = fs.readFileSync(path.resolve(__dirname, "../../pages/UserManagement.jsx"), "utf8");
    expect((page.match(/refreshAfterPartial\(\)/g) ?? []).length).toBe(2); // toggle + edit-form Save
    expect(page).toMatch(/listPendingLocks\(\)[\s\S]{0,200}listAllUsers/);
  });
  it("only the confirmed user changes on success", async () => {
    const invoke = async () => ({ ok: true, is_active: false, banned_until: FUTURE });
    const r = await applyActiveChange({ users: USERS, userId: "a", active: false, invoke, now: NOW });
    expect(r.ok).toBe(true);
    expect(r.users.map((u) => u.is_active)).toEqual([false, true]);
  });
  it("a thrown transport error becomes a failure, never an exception", async () => {
    const client = { functions: { invoke: async () => { throw new Error("network"); } } };
    expect(await invokeSetUserLock({ action: "lock", user_id: "a" }, client)).toMatchObject({ ok: false });
    const client2 = { functions: { invoke: async () => ({ data: null, error: { message: "500" } }) } };
    expect(await invokeSetUserLock({ action: "lock", user_id: "a" }, client2)).toMatchObject({ ok: false });
  });
});

describe("retry on open (the only retry mechanism)", () => {
  it("retries each queued request once, then reports what is still open", async () => {
    const calls = [];
    let listed = 0;
    const invoke = async (body) => {
      calls.push(body.action);
      if (body.action === "list_pending") {
        listed += 1;
        return { ok: true, requests: listed === 1 ? [{ id: "r1" }, { id: "r2" }] : [{ id: "r2" }] };
      }
      return { ok: true };
    };
    const open = await sweepPendingLocks(invoke);
    expect(calls).toEqual(["list_pending", "retry", "retry", "list_pending"]);
    expect(open).toEqual([{ id: "r2" }]);
  });
  it("does nothing more when nothing is queued", async () => {
    const calls = [];
    const open = await sweepPendingLocks(async (b) => { calls.push(b.action); return { ok: true, requests: [] }; });
    expect(calls).toEqual(["list_pending"]);
    expect(open).toEqual([]);
  });
});

describe("User Management routes BOTH is_active paths through the function", () => {
  const src = fs.readFileSync(path.resolve(__dirname, "../../pages/UserManagement.jsx"), "utf8");
  it("no User.update call carries is_active", () => {
    const updates = src.match(/User\.update\([\s\S]*?\);/g) ?? [];
    expect(updates.length).toBeGreaterThan(0);
    for (const u of updates) expect(u, u).not.toMatch(/is_active/);
    expect(src).not.toMatch(/patch[\s\S]{0,400}is_active:\s*editForm\.is_active/);
  });
  it("the toggle uses applyActiveChange and the edit-form Save uses setLoginActive, before any other write", () => {
    expect(src).toMatch(/applyActiveChange\(\{ users, userId: userRecord\.id, active: value \}\)/);
    const save = src.slice(src.indexOf("const handleSaveChanges"));
    expect(save.indexOf("setLoginActive(")).toBeGreaterThan(-1);
    expect(save.indexOf("setLoginActive(")).toBeLessThan(save.indexOf('base44.functions.invoke("updateUserName"'));
    expect(save.indexOf("setLoginActive(")).toBeLessThan(save.indexOf("User.update(editingUser.id, patch)"));
  });
  it("a failed lock in Save reverts the switch and stops before saving anything", () => {
    const save = src.slice(src.indexOf("const handleSaveChanges"));
    const failBranch = save.slice(save.indexOf("if (!lock.ok)"), save.indexOf("setUsers(prev => prev.map(u => u.id === editingUser.id"));
    expect(failBranch).toMatch(/is_active: editingUser\.is_active === true/);
    expect(failBranch).toMatch(/return;/);
    expect(failBranch).toMatch(/lock\.message/);
  });
  it("nothing else in src writes user_profile.is_active", () => {
    const root = path.resolve(__dirname, "../..");
    const offenders = [];
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) { if (e.name !== "__tests__" && e.name !== "docs") walk(p); continue; }
        if (!/\.(jsx?|tsx?)$/.test(e.name)) continue;
        const t = fs.readFileSync(p, "utf8");
        if (/User\??\.update\([^)]*\{[^}]*\bis_active\b/s.test(t)) offenders.push(path.relative(root, p));
        if (/from\(\s*["']user_profile["']\s*\)\s*\.update\([^)]*is_active/s.test(t)) offenders.push(path.relative(root, p));
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });
});
