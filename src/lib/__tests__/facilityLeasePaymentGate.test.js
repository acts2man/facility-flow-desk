// facility_lease_payment (migration 20261202064219): the open policy (any signed-in login, every command) is replaced by four per-command
// policies gated on can_run_payout(). Pins the migration's safety properties, that the rollback restores exactly the live policy, that the
// proof files are wired to the committed files, and the "nothing reads this table" fact the migration header relies on.
// Reads files only; no database. The behaviour itself is proved by scripts/verify-facility-lease-payment-gate-sql.sh.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const SUFFIX = "_facility_lease_payment_payout_seats_only.sql";
const MIG_FILE = fs.readdirSync(path.join(ROOT, "supabase/migrations")).find((f) => f.endsWith(SUFFIX));
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), "utf8");
const noComments = (s) => s.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const MIG = read("supabase/migrations", MIG_FILE);
const STMTS = noComments(MIG);
const RB_FILE = MIG_FILE.replace(SUFFIX, "_rollback" + SUFFIX);
const RB = read("supabase/rollbacks", RB_FILE);
const RB_STMTS = noComments(RB);
const FIXTURE = read("supabase/tests/facility_lease_payment_gate/00_fixture.sql");
const PROOF = read("supabase/tests/facility_lease_payment_gate/01_proof.sql");
const SCRIPT = read("scripts/verify-facility-lease-payment-gate-sql.sh");

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "__tests__") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(js|jsx|ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
}

describe("migration identity", () => {
  it("is stamped after the live ledger's newest version, main's newest file and every version in an open PR when re-stamped (20261202060000)", () => {
    expect(MIG_FILE.slice(0, 14) > "20261202060000").toBe(true);
  });
  it("has a one-step rollback outside the migrations folder, with the same stamp", () => {
    expect(RB).toMatch(/NOT supabase\/migrations, on purpose/);
    expect(fs.existsSync(path.join(ROOT, "supabase/migrations", RB_FILE))).toBe(false);
  });
  it("asks for an independent reviewer and never opens or closes a transaction itself", () => {
    expect(MIG).toMatch(/INDEPENDENT REVIEWER/);
    expect(STMTS).not.toMatch(/^\s*(begin|commit|rollback)\s*;/im);
  });
});

describe("the migration", () => {
  it("creates exactly one policy per command, each TO authenticated and gated on can_run_payout()", () => {
    for (const cmd of ["select", "insert", "update", "delete"]) {
      expect(STMTS).toMatch(new RegExp(`create policy facility_lease_payment_${cmd}_payout_seat on public\\.facility_lease_payment\\s+for ${cmd} to authenticated`));
    }
    expect((STMTS.match(/create policy/g) || []).length).toBe(4);
    expect((STMTS.match(/can_run_payout\(\)/g) || []).length).toBeGreaterThanOrEqual(5);
  });
  it("never writes a literal-true condition and never names anon or public", () => {
    expect(STMTS).not.toMatch(/using\s*\(\s*true\s*\)/i);
    expect(STMTS).not.toMatch(/with check\s*\(\s*true\s*\)/i);
    expect(STMTS).not.toMatch(/\banon\b|\bto public\b/i);
  });
  it("drops the open policy and is idempotent (drop if exists before every create)", () => {
    expect(STMTS).toMatch(/drop policy if exists facility_lease_payment_authenticated_all/);
    expect((STMTS.match(/drop policy if exists/g) || []).length).toBe(5);
  });
  it("changes policies only: no grant, revoke, table, column, function or trigger change", () => {
    expect(STMTS).not.toMatch(/\b(grant|revoke|alter table(?! public\.facility_lease_payment enable row level security)|create table|create or replace function|create function|create trigger|drop trigger|drop table|truncate|insert into|update public|delete from)\b/i);
  });
  it("self-checks for exactly four policies, none literally true", () => {
    expect(STMTS).toMatch(/v_n <> 4 or v_open <> 0 or v_roles <> 0/);
  });
  it("keeps the can_run_payout() additional_roles / is_active note in the header", () => {
    expect(MIG).toMatch(/ALSO counts\s+--\s+functional_assignment\.additional_roles/);
    expect(MIG).toMatch(/does NOT check user_profile\.is_active/);
  });
});

describe("the rollback", () => {
  it("restores exactly the live policy: authenticated_all, FOR ALL TO authenticated, using (true) with check (true)", () => {
    expect(RB_STMTS).toMatch(/create policy facility_lease_payment_authenticated_all on public\.facility_lease_payment\s+as permissive for all to authenticated\s+using \(true\) with check \(true\)/);
  });
  it("removes all four per-command policies and changes nothing else", () => {
    for (const cmd of ["select", "insert", "update", "delete"]) expect(RB_STMTS).toContain(`drop policy if exists facility_lease_payment_${cmd}_payout_seat`);
    expect(RB_STMTS).not.toMatch(/\b(grant|revoke|alter|create table|create or replace function|insert into|update public|delete from)\b/i);
  });
});

describe("the proof", () => {
  it("pins the three gate functions to the live md5s", () => {
    for (const m of ["89df9c8374026f5cf0fda7a3222867fc", "4285d2d96bb143ce8206fd46422a12a9", "0814f50865b7ddc49f75285706001e9c"]) expect(PROOF).toContain(m);
  });
  it("runs BEFORE, AFTER, AFTER x2, ROLLED BACK and RE-APPLIED matrices, and the additional-role and inactive cases", () => {
    for (const stage of ["1 BEFORE", "2 AFTER", "3 AFTER x2", "4 ROLLED BACK", "6 RE-APPLIED"]) expect(PROOF).toContain(`'${stage}'`);
    expect(PROOF).toMatch(/additional_roles = \[office_manager\]/);
    expect(PROOF).toMatch(/INACTIVE office_manager still passes/);
  });
  it("simulates the seven seats plus anon, loads the committed migration and rollback with \\i, and the script wires the same stamp", () => {
    for (const r of ["app_manager", "executive_director", "office_manager", "accounting_manager", "compliance_manager", "placement_agent", "caregiver"]) expect(FIXTURE).toContain(`'${r}'`);
    expect(PROOF).toMatch(/\\i :mig/);
    expect(PROOF).toMatch(/\\i :rb/);
    expect(SCRIPT).toContain(MIG_FILE);
    expect(SCRIPT).toContain(RB_FILE);
  });
});

describe("nothing reads or writes facility_lease_payment (the claim the header makes)", () => {
  it("no client file mentions the table or an entity for it", () => {
    const hits = walk(path.join(ROOT, "src")).filter((f) => /facility_lease_payment|FacilityLeasePayment/.test(fs.readFileSync(f, "utf8")));
    expect(hits).toEqual([]);
  });
  it("no edge function mentions it", () => {
    const hits = walk(path.join(ROOT, "supabase/functions")).filter((f) => /facility_lease_payment/.test(fs.readFileSync(f, "utf8")));
    expect(hits).toEqual([]);
  });
});
