// Pins 20261128023000_definer_revoke_batch3_role_helpers.sql. The behaviour was proven against production in a
// rolled-back transaction (supabase/tests/definer_revoke_batch3/PROOF_RESULT.txt); this keeps the list, the revokes, the
// rollback and the proof from drifting apart or being edited away.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const VER = "20261128023000";
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const migration = read(`supabase/migrations/${VER}_definer_revoke_batch3_role_helpers.sql`);
const rollback = read(`supabase/rollbacks/${VER}_rollback_definer_revoke_batch3_role_helpers.sql`);
const template = read("supabase/tests/definer_revoke_batch3/01_rollback_test.template.sql");
const build = read("supabase/tests/definer_revoke_batch3/build_proof_batch.sh");

const NINE = [
  "_has_functional_role", "_is_accounting_exceptions_leadership", "can_override_unavailability", "can_run_payout",
  "can_see_task", "has_finance_access", "is_exec", "is_exec_or_home_director", "kb_category_visible",
];
const sigs = (text) => [...text.matchAll(/'(public\.[a-z_0-9]+\([^']*\))'/g)].map((m) => m[1]);
const code = migration.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

describe("definer revoke batch 3 (role helpers)", () => {
  const list = sigs(code);

  it("names exactly the nine role helpers, each once", () => {
    expect(list).toHaveLength(9);
    expect(new Set(list).size).toBe(9);
    expect(list.map((s) => s.replace(/^public\./, "").replace(/\(.*$/, "")).sort()).toEqual([...NINE].sort());
  });

  it("does NOT touch the 11 token-gated ai_dev_* functions (they are called signed-out by design)", () => {
    expect(code).not.toMatch(/ai_dev_/);
  });

  it("revokes PUBLIC and anon, re-grants authenticated + service_role, never touches other grantees", () => {
    expect(code).toMatch(/revoke all on function %s from public, anon'/);
    expect(code).toMatch(/grant execute on function %s to authenticated, service_role'/);
    expect(code).not.toMatch(/from public, anon, authenticated/);
  });

  it("has a self-check that raises and covers postgres", () => {
    expect(code).toMatch(/raise exception/i);
    expect(code).toMatch(/has_function_privilege\('postgres'/);
  });

  it("changes no body, policy or table (revoke / grant only)", () => {
    expect(code).not.toMatch(/create\s+(or\s+replace\s+)?function|create\s+policy|alter\s+table|drop\s+/i);
  });

  // This used to assert that this migration was the NEWEST file in supabase/migrations. That could only hold on the day it was
  // written: every later migration (20261128024500, 20261128131137, ...) made it fail on main although nothing about this file
  // had changed. What the guard was really protecting is that the version cannot collide: two files sharing a 14-digit version
  // fail the deploy on schema_migrations_pkey (CLAUDE.md section 0A, rule 2). So it now pins that, plus the file and its rollback.
  it("its version is unique among migration files, the file exists, and its rollback sits outside supabase/migrations", () => {
    expect(VER).toMatch(/^\d{14}$/);
    const names = fs.readdirSync(path.join(ROOT, "supabase/migrations")).filter((n) => n.endsWith(".sql"));
    expect(names.filter((n) => n.startsWith(`${VER}_`))).toEqual([`${VER}_definer_revoke_batch3_role_helpers.sql`]);
    expect(fs.existsSync(path.join(ROOT, `supabase/migrations/${VER}_definer_revoke_batch3_role_helpers.sql`))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, `supabase/rollbacks/${VER}_rollback_definer_revoke_batch3_role_helpers.sql`))).toBe(true);
    expect(names.some((n) => n.includes("_rollback_"))).toBe(false);
  });

  it("rollback restores the same nine to PUBLIC, anon, authenticated, service_role", () => {
    expect(sigs(rollback).sort()).toEqual(list.slice().sort());
    expect(rollback).toMatch(/grant execute on function %s to public, anon, authenticated, service_role/);
  });

  it("proof ends in RAISE EXCEPTION, is one statement, and covers signed-out, signed-in, service_role and postgres", () => {
    expect(template).toMatch(/raise exception E'RESULT pass/);
    expect(template).toMatch(/set local role anon/);
    expect(template).toMatch(/set local role authenticated/);
    expect(template).toMatch(/set local role service_role/);
    expect(template).toMatch(/s:postgres/);
    expect(template).toMatch(/@@MIGRATION@@/);
    expect(template).toMatch(/permission denied for function/);
    expect(build).toMatch(/\$mig\$/);
    for (const n of NINE) expect(template).toContain(`public.${n}(`);
  });
});
