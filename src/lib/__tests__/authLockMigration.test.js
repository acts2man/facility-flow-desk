import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const MIG = "20261123232500_auth_lock_request.sql";
const sql = fs.readFileSync(path.join(ROOT, "supabase/migrations", MIG), "utf8");
const fn = fs.readFileSync(path.join(ROOT, "supabase/functions/set-user-lock/index.ts"), "utf8");
const logic = fs.readFileSync(path.join(ROOT, "supabase/functions/_shared/userLock.ts"), "utf8");
const config = fs.readFileSync(path.join(ROOT, "supabase/config.toml"), "utf8");
const strip = (t) => t.replace(/--[^\n]*/g, "");
const code = strip(sql);

describe("auth_lock_request table", () => {
  it("has RLS on, no policy, and no access for anon / authenticated", () => {
    expect(code).toMatch(/alter table public\.auth_lock_request enable row level security/i);
    expect(code).not.toMatch(/create policy/i);
    expect(code).toMatch(/revoke all on table public\.auth_lock_request from public, anon, authenticated/i);
    expect(code).toMatch(/grant select, insert, update on table public\.auth_lock_request to service_role/i);
    expect(code).not.toMatch(/grant[^;]*auth_lock_request[^;]*to[^;]*\b(anon|authenticated|public)\b/i);
  });
});

describe("the trigger and its guards", () => {
  it("is AFTER UPDATE OF is_active, only when the value changes, for every writer", () => {
    expect(code).toMatch(/after update of is_active on public\.user_profile\s+for each row\s+when \(old\.is_active is distinct from new\.is_active\)/i);
    // Unlike the BEFORE guards it must NOT skip service_role / postgres.
    const body = code.slice(code.indexOf("create or replace function public.user_profile_is_active_lock"), code.indexOf("create trigger"));
    expect(body).not.toMatch(/current_user/i);
  });
  it("refuses the owner by id AND by email", () => {
    expect(code).toContain("41e48971-5109-4b7f-b81c-02177f6cf06a");
    expect(code).toContain("troy@reputationguardians.net");
    expect(code).toMatch(/hint = 'owner_account'/);
  });
  it("refuses the last active administrator, excluding banned administrators, under an advisory lock", () => {
    expect(code).toMatch(/pg_advisory_xact_lock/);
    expect(code).toMatch(/hint = 'last_active_administrator'/);
    expect(code).toMatch(/u\.banned_until is not null\s+and u\.banned_until > now\(\)/);
    expect(code).toMatch(/auth_lock_active_admin_count\(new\.id\) = 0/);
  });
  it("'administrator' is exactly role = admin OR functional app_manager, same as can_administer_user_accounts()", () => {
    const def = code.slice(code.indexOf("create or replace function public.auth_lock_is_admin"), code.indexOf("create or replace function public.auth_lock_active_admin_count"));
    expect(def).toMatch(/up\.role = 'admin'/);
    expect(def).toMatch(/lower\(fa\.user_email\) = lower\(up\.email\)/);
    expect(def).toMatch(/fa\.assigned_role = 'app_manager'/);
    const guard = fs.readFileSync(path.join(ROOT, "supabase/migrations/20261009030049_guard_user_account_fields.sql"), "utf8");
    expect(guard).toMatch(/up\.role = 'admin'/);
    expect(guard).toMatch(/fa\.assigned_role = any \(array\['app_manager'\]\)/);
  });
  it("never writes Auth state, is_active defaults, approval fields or policies", () => {
    expect(code).not.toMatch(/update\s+auth\.users/i);
    expect(code).not.toMatch(/banned_until\s*=/i);
    expect(code).not.toMatch(/alter table public\.user_profile/i);
    expect(code).not.toMatch(/approval_status|denial_reason/i);
    expect(code).not.toMatch(/(create|alter|drop) policy/i);
  });
  it("every function revokes public / anon, and the revoke helper is service_role only", () => {
    for (const f of ["auth_lock_is_admin(uuid)", "auth_lock_active_admin_count(uuid)", "user_profile_is_active_lock()", "auth_lock_revoke_sessions(uuid)"]) {
      expect(code, f).toContain(`revoke all on function public.${f} from public, anon, authenticated;`);
    }
    expect(code).toMatch(/grant execute on function public\.auth_lock_revoke_sessions\(uuid\) to service_role/);
  });
  it("is stamped after the live ledger maximum recorded when it was written", () => {
    expect(MIG.slice(0, 14) > "20261123193813").toBe(true);
  });
});

describe("set-user-lock function", () => {
  it("is declared with JWT verification ON", () => {
    expect(config).toMatch(/\[functions\.set-user-lock\]\s*\nverify_jwt = true/);
  });
  it("checks the caller is an administrator in Postgres, as the caller", () => {
    expect(fn).toMatch(/asCaller\.rpc\("can_administer_user_accounts"\)/);
    expect(fn).toMatch(/isAdmin !== true[\s\S]{0,120}403/);
  });
  it("is the only place the Auth admin API is called, and only for ban state", () => {
    expect(fn).toMatch(/auth\.admin\.updateUserById\(id, \{ ban_duration: duration \}\)/);
    expect(fn).not.toMatch(/auth\.admin\.(deleteUser|createUser|inviteUserByEmail|generateLink|signOut)/);
    const others = [];
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) { if (e.name !== "node_modules") walk(p); continue; }
        if (/auth\.admin\./.test(fs.readFileSync(p, "utf8")) && !p.endsWith(path.join("set-user-lock", "index.ts")) && !p.includes("__tests__")) others.push(path.relative(ROOT, p));
      }
    };
    walk(path.join(ROOT, "supabase/functions"));
    expect(others).toEqual([]);
  });
  it("uses exactly the two ban durations asked for, and writes nothing but is_active", () => {
    expect(logic).toMatch(/LOCK_BAN_DURATION = "876000h"/);
    expect(logic).toMatch(/UNLOCK_BAN_DURATION = "none"/);
    const updates = fn.match(/\.update\(\{[^}]*\}\)/g) ?? [];
    const profileUpdates = fn.match(/from\("user_profile"\)\s*\.update\(\{ is_active: value \}\)/g) ?? [];
    expect(profileUpdates.length).toBe(1);
    expect(fn).not.toMatch(/\b(tab_access|departments|inbox_email|additional_roles|assigned_role)\b\s*:/);
    expect(updates.length).toBeGreaterThan(0);
  });
  it("the flip always precedes the ban in both directions", () => {
    const lockSrc = logic.slice(logic.indexOf("export async function runLock"), logic.indexOf("async function undoLock"));
    expect(lockSrc.indexOf("d.setActive(id, false)")).toBeLessThan(lockSrc.indexOf("d.setBan(id, LOCK_BAN_DURATION)"));
    const unlockSrc = logic.slice(logic.indexOf("export async function runUnlock"), logic.indexOf("// ── RETRY"));
    expect(unlockSrc.indexOf("d.setActive(id, true)")).toBeLessThan(unlockSrc.indexOf("d.setBan(id, UNLOCK_BAN_DURATION)"));
  });
  it("no scheduler or second system-caller branch was added", () => {
    expect(code).not.toMatch(/cron\./i);
    expect(fn).not.toMatch(/cron_token|vault\.|decrypted_secrets/i);
    expect(fn).not.toMatch(/Bearer \$\{serviceKey\}/);
  });
});
