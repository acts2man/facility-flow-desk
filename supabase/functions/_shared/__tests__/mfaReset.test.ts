import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { MFA_RESET_TEXT, parseMfaReset, runMfaReset, type MfaResetDeps } from "../mfaReset";
import { OWNER_USER_ID, OWNER_EMAIL } from "../userLock";

const ADMIN = { id: "11111111-1111-4111-8111-111111111111", email: "admin@example.com" };
const TARGET = "22222222-2222-4222-8222-222222222222";

// A fake Auth world: factors per user, sessions, audit rows, and switchable failures.
function world(o: {
  factors?: string[]; profile?: { id: string; email: string | null } | null;
  failList?: "first" | "second"; failDeleteAt?: number; failRevoke?: boolean; ghostFactor?: boolean;
  auditThrows?: boolean;
} = {}) {
  const state = {
    factors: [...(o.factors ?? ["f1"])],
    sessions: 2,
    audits: [] as Array<{ result: string; removed: number }>,
    calls: [] as string[],
  };
  let listN = 0;
  let deleteN = 0;
  const deps: MfaResetDeps = {
    async getProfile(id) {
      state.calls.push("profile");
      return o.profile === undefined ? { id, email: "target@example.com" } : o.profile;
    },
    async listFactorIds() {
      listN += 1;
      state.calls.push(`list${listN}`);
      if ((o.failList === "first" && listN === 1) || (o.failList === "second" && listN === 2)) {
        return { ok: false, error: "boom" };
      }
      return { ok: true, ids: [...state.factors, ...(o.ghostFactor && listN === 2 ? ["ghost"] : [])] };
    },
    async deleteFactor(_u, f) {
      deleteN += 1;
      state.calls.push(`delete:${f}`);
      if (o.failDeleteAt === deleteN) return { ok: false, error: "nope" };
      state.factors = state.factors.filter((x) => x !== f);
      return { ok: true };
    },
    async revokeSessions() {
      state.calls.push("revoke");
      if (o.failRevoke) return { ok: false, error: "x" };
      state.sessions = 0;
      return { ok: true };
    },
    async audit(e) {
      if (o.auditThrows) throw new Error("audit down");
      state.audits.push({ result: e.result, removed: e.removed });
    },
  };
  return { state, deps };
}

describe("parseMfaReset", () => {
  it("needs the reset_mfa action and a uuid", () => {
    expect(parseMfaReset({ action: "reset_mfa", user_id: TARGET })).toEqual({ ok: true, user_id: TARGET });
    expect(parseMfaReset({ action: "reset_mfa", user_id: "x" }).ok).toBe(false);
    expect(parseMfaReset({ action: "lock", user_id: TARGET }).ok).toBe(false);
    expect(parseMfaReset(null).ok).toBe(false);
  });
});

describe("runMfaReset", () => {
  it("removes every factor, ends sessions, then confirms none are left", async () => {
    const w = world({ factors: ["f1", "f2"] });
    const r = await runMfaReset(TARGET, ADMIN, w.deps);
    expect(r).toEqual({ ok: true, removed: 2, sessions_ended: true, message: MFA_RESET_TEXT.done });
    expect(w.state.factors).toEqual([]);
    expect(w.state.sessions).toBe(0);
    expect(w.state.calls).toEqual(["profile", "list1", "delete:f1", "delete:f2", "revoke", "list2"]);
    expect(w.state.audits).toEqual([{ result: "reset", removed: 2 }]);
  });

  it("with no factor it still succeeds and says so", async () => {
    const w = world({ factors: [] });
    const r = await runMfaReset(TARGET, ADMIN, w.deps);
    expect(r.ok).toBe(true);
    expect(r.message).toBe(MFA_RESET_TEXT.nothing);
    expect(w.state.audits[0].result).toBe("nothing_to_reset");
  });

  it("refuses your own login and touches nothing", async () => {
    const w = world();
    const r = await runMfaReset(ADMIN.id, ADMIN, w.deps);
    expect(r).toMatchObject({ ok: false, code: "self" });
    expect(w.state.calls).toEqual([]);
  });

  it("refuses the owner's login for anyone but the owner (by id or by email)", async () => {
    for (const profile of [{ id: OWNER_USER_ID, email: "x@example.com" }, { id: TARGET, email: OWNER_EMAIL.toUpperCase() }]) {
      const w = world({ profile });
      const r = await runMfaReset(profile.id, ADMIN, w.deps);
      expect(r).toMatchObject({ ok: false, code: "owner" });
      expect(w.state.factors).toEqual(["f1"]);
      expect(w.state.calls).toEqual(["profile"]);
    }
  });

  it("an unknown login is refused", async () => {
    const w = world({ profile: null });
    expect(await runMfaReset(TARGET, ADMIN, w.deps)).toMatchObject({ ok: false, code: "not_found" });
  });

  it("a failed first list changes nothing", async () => {
    const w = world({ failList: "first" });
    const r = await runMfaReset(TARGET, ADMIN, w.deps);
    expect(r).toMatchObject({ ok: false, code: "list_failed", removed: 0 });
    expect(w.state.factors).toEqual(["f1"]);
  });

  it("a delete failure stops, says partial only when something was removed", async () => {
    const first = world({ factors: ["f1", "f2"], failDeleteAt: 1 });
    expect(await runMfaReset(TARGET, ADMIN, first.deps)).toMatchObject({ ok: false, code: "delete_failed", removed: 0, message: MFA_RESET_TEXT.failed });
    const second = world({ factors: ["f1", "f2"], failDeleteAt: 2 });
    expect(await runMfaReset(TARGET, ADMIN, second.deps)).toMatchObject({ ok: false, code: "delete_failed", removed: 1, message: MFA_RESET_TEXT.partial });
    expect(second.state.calls).not.toContain("revoke");
  });

  it("is never ok unless the read-back shows no factor", async () => {
    const ghost = world({ ghostFactor: true });
    expect(await runMfaReset(TARGET, ADMIN, ghost.deps)).toMatchObject({ ok: false, code: "not_confirmed" });
    const unreadable = world({ failList: "second" });
    expect(await runMfaReset(TARGET, ADMIN, unreadable.deps)).toMatchObject({ ok: false, code: "not_confirmed" });
  });

  it("a failed session end is reported but the reset still counts", async () => {
    const w = world({ failRevoke: true });
    expect(await runMfaReset(TARGET, ADMIN, w.deps)).toMatchObject({ ok: true, sessions_ended: false });
  });

  it("an audit failure never changes the answer", async () => {
    const w = world({ auditThrows: true });
    expect((await runMfaReset(TARGET, ADMIN, w.deps)).ok).toBe(true);
  });
});

describe("edge function wiring", () => {
  const src = fs.readFileSync(path.resolve(__dirname, "../../set-user-lock/index.ts"), "utf8");
  it("handles reset_mfa only after the administrator check", () => {
    const gate = src.indexOf('rpc("can_administer_user_accounts")');
    const reset = src.indexOf('action === "reset_mfa"');
    expect(gate).toBeGreaterThan(0);
    expect(reset).toBeGreaterThan(gate);
    expect(src.indexOf("if (isAdmin !== true)")).toBeLessThan(reset);
  });
  it("uses the Auth admin MFA API and the audit log", () => {
    expect(src).toContain("auth.admin.mfa.listFactors");
    expect(src).toContain("auth.admin.mfa.deleteFactor");
    expect(src).toContain('action: "mfa_reset"');
  });
  it("set-user-lock stays declared with JWT verification on", () => {
    const toml = fs.readFileSync(path.resolve(__dirname, "../../../config.toml"), "utf8");
    expect(toml).toMatch(/\[functions\.set-user-lock\]\s*\nverify_jwt = true/);
  });
});
