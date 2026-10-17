// Pins 20261012133157_close_open_payout_functions.sql. The behaviour is proven
// against Postgres by scripts/verify-close-payout-functions-sql.sh; this only
// keeps the guards and the revokes from being edited away, and keeps the edit
// to each function down to the one listed in edits.json.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const ROOT = process.cwd();
const T = path.join(ROOT, "supabase/tests/close_payout_functions");
const sql = fs.readFileSync(
  path.join(ROOT, "supabase/migrations/20261012133157_close_open_payout_functions.sql"),
  "utf8",
);
// Executable part only; the header and rollback block are commented out.
const live = sql
  .split("\n")
  .filter((l) => !l.trimStart().startsWith("--"))
  .join("\n");
const EDITS = JSON.parse(fs.readFileSync(path.join(T, "edits.json"), "utf8"));
const md5 = (s) => crypto.createHash("md5").update(s).digest("hex");

// pg_get_functiondef text: from the CREATE line to the closing $function$.
function fnDef(text, name) {
  const head = `CREATE OR REPLACE FUNCTION public.${name}(`;
  const start = text.startsWith(head) ? 0 : text.indexOf(`\n${head}`) + 1;
  expect(start).toBeGreaterThan(0);
  const end = text.indexOf("$function$;", start);
  expect(end).toBeGreaterThan(start);
  return text.slice(start, end + "$function$".length) + "\n";
}

// md5(pg_get_functiondef) read from production on 2026-10-12, before.
const LIVE_MD5 = {
  get_staff_payout_entries: "b2b593e0c07c4f27ac1285964f156669",
  get_staff_payment_history: "a04591eddc5a69babad72bb8ff543ece",
  payout_adjustment_lines: "cd75e5b62147f0f2219c799b0f91e094",
  payout_adjustment_lines_by_ids: "b4abd26bcc8e96b1e4e07ef7bb30a465",
  payout_rate_at_home: "311563df396cd261904692e24315821b",
  get_payout_runs: "6ff7dd4e924cf67bc3a101444c624a3f",
  check_ach_enrollment_gaps: "9b69ab0447554d3c2ff6640f5e29986b",
  check_unbacked_paid_timecards: "e06abd65dbe4560d988f83527e724cf8",
  generate_disbursement_batch: "97c5cda80121b433f4de5f24d70241e8",
};
// md5(pg_get_functiondef) after the migration, from the verify script.
const AFTER_MD5 = Object.fromEntries(
  fs
    .readFileSync(path.join(T, "after_md5.txt"), "utf8")
    .split("\n")
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => {
      const [sig, h] = l.split(" ");
      return [sig.replace(/^public\./, "").replace(/\(.*$/, ""), h];
    }),
);

const SIGS = {
  get_staff_payout_entries: "(uuid)",
  get_staff_payment_history: "(uuid)",
  payout_adjustment_lines: "(uuid, uuid, text)",
  payout_adjustment_lines_by_ids: "(uuid[])",
  payout_rate_at_home: "()",
  get_payout_runs: "(date, date)",
  check_ach_enrollment_gaps: "(boolean)",
  check_unbacked_paid_timecards: "(boolean, boolean)",
  generate_disbursement_batch: "(date, date, text, boolean, boolean)",
};
const CRON_ONLY = {
  check_mismatched_timesheet_links: "(boolean)",
  check_missing_timesheet_links: "()",
  check_orphaned_timesheet_links: "()",
  check_pay_period_coverage: "()",
  ensure_pay_periods: "(integer)",
  drain_timesheet_link_dispatch: "()",
};

describe("payout / pay-data functions are closed to non-payroll logins", () => {
  it("covers exactly the nine functions", () => {
    expect(EDITS.map((e) => e.name).sort()).toEqual(Object.keys(SIGS).sort());
    expect(live.match(/CREATE OR REPLACE FUNCTION/g)).toHaveLength(9);
  });

  for (const e of EDITS) {
    describe(e.name, () => {
      const before = fnDef(fs.readFileSync(path.join(T, e.file), "utf8"), e.name);
      const after = fnDef(sql, e.name);

      it("the evidence file is the live text", () => {
        expect(md5(before)).toBe(LIVE_MD5[e.name]);
      });

      it("is the live definition with only the can_run_payout() guard added", () => {
        expect(before.split(e.old).length).toBe(2);
        expect(after).toBe(before.replace(e.old, e.new));
        expect(e.new).toMatch(/public\.can_run_payout\(\)/);
        expect(md5(after)).toBe(AFTER_MD5[e.name]);
      });

      it("keeps SECURITY DEFINER / INVOKER and search_path", () => {
        const hdr = (s) => s.slice(0, s.indexOf("AS $function$"));
        expect(hdr(after)).toBe(hdr(before));
      });
    });
  }

  it("writers refuse with 42501; the two alert checks only on p_dry_run => false", () => {
    const gdb = EDITS.find((e) => e.name === "generate_disbursement_batch").new;
    expect(gdb).toMatch(/raise exception 'Not authorized to build payout runs' using errcode = '42501'/);
    for (const n of ["check_ach_enrollment_gaps", "check_unbacked_paid_timecards"]) {
      const g = EDITS.find((e) => e.name === n).new.toLowerCase();
      expect(g).toMatch(/if not p_dry_run then\s+raise exception '[^']+' using errcode = '42501';\s+end if;\s+return;/);
    }
  });

  it("lets only the cron (postgres, no SET ROLE, no JWT) and service-role callers past the alert-check guard", () => {
    for (const n of ["check_ach_enrollment_gaps", "check_unbacked_paid_timecards"]) {
      const g = EDITS.find((e) => e.name === n).new.toLowerCase().replace(/\s+/g, " ");
      expect(g).toContain(
        "and not (auth.uid() is null and (current_setting('role') = 'service_role' or (current_setting('role') = 'none' and session_user = 'postgres')))",
      );
    }
    // No other function gets a bypass.
    for (const e of EDITS) {
      if (["check_ach_enrollment_gaps", "check_unbacked_paid_timecards"].includes(e.name)) continue;
      expect(e.new).not.toMatch(/current_setting\('role'\)|session_user|service_role/);
    }
  });

  it("revokes EXECUTE from PUBLIC and anon on all fifteen, and grants nothing", () => {
    for (const [n, s] of Object.entries({ ...SIGS, ...CRON_ONLY })) {
      expect(live).toContain(`REVOKE EXECUTE ON FUNCTION public.${n}${s} FROM PUBLIC, anon;`);
    }
    expect(live.match(/\brevoke\b/gi)).toHaveLength(15);
    expect(live).not.toMatch(/\bgrant\b/i);
    expect(live).not.toMatch(/\bFROM [^;]*\b(authenticated|service_role)\b/);
  });

  it("does not touch the functions non-payroll roles use", () => {
    for (const n of ["create_extra_days_payout", "find_payee_matches", "get_adjustment_period_window"]) {
      expect(live).not.toContain(n);
    }
  });

  // UPDATED DELIBERATELY (2026-10-17). This migration left create_extra_days_payout
  // open because home_director / compliance_manager use it. It is now closed by
  // 20261017042345_lock_extra_days_1099_and_rate_type_functions.sql with a rule
  // that keeps those seats, home-scoped (Troy's decision): payroll tier at any
  // home, home_director / compliance_manager only at their own homes. The
  // assertion above still holds for THIS file; this one pins where the rule
  // now lives so "left open on purpose" can no longer be read as current.
  it("create_extra_days_payout is no longer open: the 20261017042345 migration gates it", () => {
    const next = fs.readFileSync(
      path.join(ROOT, "supabase/migrations/20261017042345_lock_extra_days_1099_and_rate_type_functions.sql"),
      "utf8",
    );
    expect(next).toContain("CREATE OR REPLACE FUNCTION public.create_extra_days_payout(");
    expect(next).toContain("public._has_functional_role(array['home_director','compliance_manager'])");
    expect(next).toContain("from user_facility_access ufa");
  });

  it("keeps the rollback grants", () => {
    for (const [n, s] of Object.entries(SIGS)) {
      if (n === "check_unbacked_paid_timecards") continue;
      const to = n === "payout_rate_at_home" ? "anon" : "PUBLIC, anon";
      expect(sql).toContain(`-- GRANT EXECUTE ON FUNCTION public.${n}${s} TO ${to};`);
    }
    for (const [n, s] of Object.entries(CRON_ONLY)) {
      expect(sql).toContain(`-- GRANT EXECUTE ON FUNCTION public.${n}${s} TO PUBLIC, anon;`);
    }
  });
});
