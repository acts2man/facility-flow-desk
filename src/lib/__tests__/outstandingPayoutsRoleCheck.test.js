// Pins 20261012013412_outstanding_payouts_role_check.sql. The behaviour is
// proven against Postgres by scripts/verify-outstanding-payouts-role-sql.sh
// (Part 1) and scripts/verify-loan-sql.sh -> supabase/tests/loans/04_write_gate.sql
// (Part 2); this only keeps the clauses from being edited away.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const ROOT = process.cwd();
const sql = fs.readFileSync(
  path.join(ROOT, "supabase/migrations/20261012013412_outstanding_payouts_role_check.sql"),
  "utf8",
);
// Executable part only; the rollback blocks are commented out.
const live = sql
  .split("\n")
  .filter((l) => !l.trimStart().startsWith("--"))
  .join("\n");
const LIVE_BEFORE = fs.readFileSync(
  path.join(ROOT, "supabase/tests/outstanding_payouts_role/00_live_get_outstanding_payouts.sql"),
  "utf8",
);

// The executable definition starts at column 0; the rollback copies start "-- ".
function fnDef(text, name) {
  const head = `CREATE OR REPLACE FUNCTION public.${name}(`;
  const start = text.startsWith(head) ? 0 : text.indexOf(`\n${head}`) + 1;
  expect(start).toBeGreaterThan(-1);
  expect(text.slice(start, start + head.length)).toBe(head);
  const end = text.indexOf("$function$;", start);
  return text.slice(start, end + "$function$".length) + "\n";
}

describe("Part 1: get_outstanding_payouts is closed to non-payroll logins", () => {
  it("the evidence file is the live text (md5 of pg_get_functiondef)", () => {
    const md5 = crypto.createHash("md5").update(fnDef(LIVE_BEFORE, "get_outstanding_payouts")).digest("hex");
    expect(md5).toBe("0b7c9b97f83612e5eb6170a4f3b7bf53");
  });

  it("is the live definition with only the can_run_payout() check added", () => {
    const after = fnDef(sql, "get_outstanding_payouts");
    const expected = fnDef(LIVE_BEFORE, "get_outstanding_payouts").replace(
      " WHERE (p_llc_id   IS NULL OR b.llc_id   = p_llc_id)\n",
      " WHERE (select public.can_run_payout())\n   AND (p_llc_id   IS NULL OR b.llc_id   = p_llc_id)\n",
    );
    expect(after).toBe(expected);
    expect(after).toContain(" STABLE SECURITY DEFINER\n SET search_path TO 'public'\n");
  });

  it("changes no grant", () => {
    expect(live).not.toMatch(/\b(grant|revoke)\b/i);
  });
});

describe("Part 2: advance writes are limited to the payroll tier", () => {
  it("assert_loan_write_access checks can_run_payout(), same message and errcode", () => {
    const def = fnDef(sql, "assert_loan_write_access");
    expect(def).toBe(
      "CREATE OR REPLACE FUNCTION public.assert_loan_write_access()\n" +
        " RETURNS void\n LANGUAGE plpgsql\n STABLE\n SET search_path TO 'public'\nAS $function$\n" +
        "begin\n  if not public.can_run_payout() then\n" +
        "    raise exception 'Not authorized to change worker loans' using errcode = '42501';\n" +
        "  end if;\nend;\n$function$\n",
    );
  });

  it("does not touch has_finance_access()", () => {
    expect(live).not.toMatch(/FUNCTION public\.has_finance_access/i);
  });

  it("keeps both rollback blocks", () => {
    expect(sql).toContain("-- CREATE OR REPLACE FUNCTION public.get_outstanding_payouts(");
    expect(sql).toContain("-- CREATE OR REPLACE FUNCTION public.assert_loan_write_access()");
    expect(sql).toContain("--   if not public.has_finance_access() then");
    expect(sql).toContain("c9cf5c4c99ebe08d60b99895564ec81a");
  });
});
