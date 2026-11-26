// Pins 20261126021500_fix_sync_billing_flags_delete.sql: the fix changes exactly ONE line of
// sync_resident_billing_flags (the bare "DELETE FROM _want;" that the API login's safeupdate extension refuses),
// leaves no bare DELETE/UPDATE behind, and the rollback restores the previous text.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const VER = "20261126021500";
const OLD = read("supabase/migrations/20261118043100_audit_and_sync_hold_billing_flags.sql");
const NEW = read(`supabase/migrations/${VER}_fix_sync_billing_flags_delete.sql`);
const RB = read(`supabase/rollbacks/${VER}_rollback_fix_sync_billing_flags_delete.sql`);

const fnText = (s) => {
  const i = s.indexOf("CREATE OR REPLACE FUNCTION public.sync_resident_billing_flags");
  expect(i).toBeGreaterThan(-1);
  const end = s.indexOf("$function$;", i) + "$function$;".length;
  return s.slice(i, end);
};

describe("sync_resident_billing_flags bare DELETE fix", () => {
  const oldFn = fnText(OLD);
  const newFn = fnText(NEW);

  it("differs from the function it replaces in exactly one line", () => {
    const a = oldFn.split("\n");
    const b = newFn.split("\n");
    expect(b.length).toBe(a.length);
    const diff = a.map((l, i) => [l, b[i]]).filter(([x, y]) => x !== y);
    expect(diff).toHaveLength(1);
    expect(diff[0][0].trim()).toBe("DELETE FROM _want;");
    expect(diff[0][1]).toMatch(/^\s*DELETE FROM _want WHERE true;/);
  });

  it("leaves no DELETE or UPDATE without a WHERE in the function", () => {
    let body = newFn.replace(/--[^\n]*/g, " ").toLowerCase();
    for (let i = 0; i < 6; i++) body = body.replace(/\([^()]*\)/g, " ");
    const bare = [...body.matchAll(/(delete\s+from\s+[^;]*)/g)].map((m) => m[1]).filter((s) => !/\bwhere\b/.test(s));
    const bareUpdates = [...body.matchAll(/(update\s+[a-z_."]+\s+(?:as\s+\w+\s+)?set\s[^;]*)/g)].map((m) => m[1]).filter((s) => !/\bwhere\b/.test(s));
    expect(bare).toEqual([]);
    expect(bareUpdates).toEqual([]);
  });

  it("changes nothing but this function and its grants", () => {
    const code = NEW.replace(/^--.*$/gm, "");
    expect(code.match(/create\s+(or\s+replace\s+)?function/gi)).toHaveLength(1);
    expect(code).not.toMatch(/\b(alter\s+table|create\s+policy|drop\s+function|truncate)\b/i);
    expect(code).toMatch(/revoke all on function public\.sync_resident_billing_flags\(uuid\) from public, anon;/);
    expect(code).toMatch(/grant execute on function public\.sync_resident_billing_flags\(uuid\) to authenticated, service_role;/);
  });

  it("says a second reviewer is required, and that it does not re-sync flags", () => {
    expect(NEW).toMatch(/SECOND REVIEWER REQUIRED/);
    expect(NEW).toMatch(/does NOT re-sync any/i);
  });

  it("the rollback restores the previous function text exactly", () => {
    expect(fnText(RB)).toBe(oldFn);
  });

  it("the proof is one statement that always ends in an error", () => {
    const t = read("supabase/tests/fix_sync_billing_flags_delete/01_rollback_test.template.sql");
    expect(t).toMatch(/@@MIGRATION@@/);
    expect(t).toMatch(/raise exception E'RESULT/);
    expect(t.trimEnd().endsWith("end $proof$;")).toBe(true);
  });
});
