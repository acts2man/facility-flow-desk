// Pins 20261012033513_payout_preview_role_check.sql. The behaviour is proven
// against Postgres by scripts/verify-payout-preview-role-sql.sh; this only
// keeps the guard and the revoke from being edited away.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const ROOT = process.cwd();
const sql = fs.readFileSync(
  path.join(ROOT, "supabase/migrations/20261012033513_payout_preview_role_check.sql"),
  "utf8",
);
// Executable part only; the rollback block is commented out.
const live = sql
  .split("\n")
  .filter((l) => !l.trimStart().startsWith("--"))
  .join("\n");
const LIVE_BEFORE = fs.readFileSync(
  path.join(ROOT, "supabase/tests/payout_preview_role/00_live_get_period_payout_preview.sql"),
  "utf8",
);

// The executable definition starts at column 0; the rollback copy starts "-- ".
function fnDef(text, name) {
  const head = `CREATE OR REPLACE FUNCTION public.${name}(`;
  const start = text.startsWith(head) ? 0 : text.indexOf(`\n${head}`) + 1;
  expect(start).toBeGreaterThan(0);
  expect(text.slice(start, start + head.length)).toBe(head);
  const end = text.indexOf("end $function$;", start);
  expect(end).toBeGreaterThan(start);
  return text.slice(start, end + "end $function$".length) + "\n";
}

const GUARD =
  "begin\n" +
  "  -- Payroll tier only (app_manager, executive_director, office_manager), the\n" +
  "  -- same check get_outstanding_payouts and the loan reads use. Anyone else,\n" +
  "  -- and a call with no signed-in user, gets zero rows.\n" +
  "  if not (select public.can_run_payout()) then\n" +
  "    return;\n" +
  "  end if;\n" +
  "  if p_start is null then";

describe("get_period_payout_preview is closed to non-payroll logins", () => {
  it("the evidence file is the live text (md5 of pg_get_functiondef)", () => {
    const md5 = crypto.createHash("md5").update(fnDef(LIVE_BEFORE, "get_period_payout_preview")).digest("hex");
    expect(md5).toBe("d1b81c2379508a472d8418186043623e");
  });

  it("is the live definition with only the can_run_payout() guard added", () => {
    const after = fnDef(sql, "get_period_payout_preview");
    const before = fnDef(LIVE_BEFORE, "get_period_payout_preview");
    expect(before.split("begin\n  if p_start is null then").length).toBe(2);
    expect(after).toBe(before.replace("begin\n  if p_start is null then", GUARD));
    expect(crypto.createHash("md5").update(after).digest("hex")).toBe("2be2b8a7bed0c04f9ca46cd50c6c4fac");
  });

  it("stays SECURITY INVOKER, STABLE, search_path public", () => {
    const after = fnDef(sql, "get_period_payout_preview");
    expect(after).toContain(" LANGUAGE plpgsql\n STABLE\n SET search_path TO 'public'\nAS $function$\n");
    expect(after).not.toMatch(/SECURITY DEFINER/);
  });

  it("revokes EXECUTE from PUBLIC and anon, and grants nothing", () => {
    expect(live).toContain(
      "REVOKE EXECUTE ON FUNCTION public.get_period_payout_preview(date, date) FROM PUBLIC, anon;",
    );
    expect(live.match(/\brevoke\b/gi)).toHaveLength(1);
    expect(live).not.toMatch(/\bgrant\b/i);
    expect(live).not.toMatch(/\bauthenticated\b|\bservice_role\b/);
  });

  it("touches no other function", () => {
    expect(live.match(/CREATE OR REPLACE FUNCTION/g)).toHaveLength(1);
  });

  it("keeps the rollback block", () => {
    expect(sql).toContain("-- CREATE OR REPLACE FUNCTION public.get_period_payout_preview(");
    expect(sql).toContain(
      "-- GRANT EXECUTE ON FUNCTION public.get_period_payout_preview(date, date) TO PUBLIC, anon;",
    );
    expect(sql).toContain("d1b81c2379508a472d8418186043623e");
  });
});
