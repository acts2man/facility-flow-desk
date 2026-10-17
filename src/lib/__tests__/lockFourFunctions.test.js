// Pins 20261017042345_lock_extra_days_1099_and_rate_type_functions.sql.
// The behaviour was proven against production in rolled-back dry runs (PR
// body); this keeps each function to its live text plus the edits listed in
// supabase/tests/lock_four_functions/edits.json, and keeps the guards, the
// revokes and the rollback from being edited away.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const ROOT = process.cwd();
const T = path.join(ROOT, "supabase/tests/lock_four_functions");
const VER = "20261017042345";
const sql = fs.readFileSync(
  path.join(ROOT, `supabase/migrations/${VER}_lock_extra_days_1099_and_rate_type_functions.sql`),
  "utf8",
);
const rollback = fs.readFileSync(
  path.join(ROOT, `supabase/rollback/${VER}_lock_four_functions_before.sql`),
  "utf8",
);
// Executable part only; the header and rollback block are commented out.
const live = sql
  .split("\n")
  .filter((l) => !l.startsWith("--"))
  .join("\n");
const EDITS = JSON.parse(fs.readFileSync(path.join(T, "edits.json"), "utf8"));
const md5 = (s) => crypto.createHash("md5").update(s).digest("hex");

// pg_get_functiondef text: from the CREATE line to the closing $function$.
function fnDef(text, name) {
  const head = `CREATE OR REPLACE FUNCTION public.${name}(`;
  const start = text.startsWith(head) ? 0 : text.indexOf(`\n${head}`) + 1;
  expect(text.startsWith(head) || start > 0).toBe(true);
  const end = text.indexOf("$function$;", start);
  expect(end).toBeGreaterThan(start);
  return text.slice(start, end + "$function$".length) + "\n";
}

// md5(pg_get_functiondef) read from production on 2026-10-17, before.
const LIVE_MD5 = {
  get_staff_1099_totals: "d348c552f151bcd4ea92d75c4d45c8d4",
  create_extra_days_payout: "c6e37e59a664e8ed8b26ca3b75819a5b",
  check_orphaned_timesheet_links: "38496fde78875d0c5315b30f09a0dc8c",
  payout_rate_type_at_home: "d0a76a95380fde45b7123a84a26cc630",
};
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
  get_staff_1099_totals: "(uuid)",
  create_extra_days_payout: "(uuid, text, numeric, text, date, date, text, date)",
  check_orphaned_timesheet_links: "()",
  payout_rate_type_at_home: "()",
};
const NAMES = Object.keys(SIGS);
const flat = (s) => s.toLowerCase().replace(/\s+/g, " ");

describe("four open functions are locked down", () => {
  it("covers exactly the four functions", () => {
    expect([...new Set(EDITS.map((e) => e.name))].sort()).toEqual([...NAMES].sort());
    expect(live.match(/CREATE OR REPLACE FUNCTION/g)).toHaveLength(4);
  });

  for (const name of NAMES) {
    describe(name, () => {
      const before = fnDef(fs.readFileSync(path.join(T, `00_live_${name}.sql`), "utf8"), name);
      const after = fnDef(sql, name);

      it("the evidence file is the live text", () => {
        expect(md5(before)).toBe(LIVE_MD5[name]);
      });

      it("is the live definition with only the listed edits", () => {
        let expected = before;
        for (const e of EDITS.filter((x) => x.name === name)) {
          expect(expected.split(e.old).length).toBe(2);
          expected = expected.replace(e.old, e.new);
        }
        expect(after).toBe(expected);
        expect(md5(after)).toBe(AFTER_MD5[name]);
      });

      it("keeps SECURITY DEFINER / INVOKER, signature and search_path", () => {
        const hdr = (s) => s.slice(0, s.indexOf("AS $function$"));
        expect(hdr(after)).toBe(hdr(before));
      });

      it("the rollback file holds the live text", () => {
        expect(rollback).toContain(before.trimEnd() + ";");
        expect(rollback).toContain(`md5 ${LIVE_MD5[name]}`);
      });
    });
  }

  it("the two readers return nothing outside the payroll tier", () => {
    for (const n of ["get_staff_1099_totals", "payout_rate_type_at_home"]) {
      expect(flat(fnDef(sql, n))).toContain("where (select public.can_run_payout())");
    }
  });

  it("check_orphaned_timesheet_links: payroll tier, the cron and service role only", () => {
    const g = flat(fnDef(sql, "check_orphaned_timesheet_links"));
    expect(g).toContain(
      "if not (select public.can_run_payout()) and not (auth.uid() is null and (current_setting('role') = 'service_role' or (current_setting('role') = 'none' and session_user = 'postgres'))) then raise exception 'not authorized to run the orphaned timesheet link check' using errcode = '42501'; end if;",
    );
    // The guard runs before anything is written.
    expect(g.indexOf("can_run_payout")).toBeLessThan(g.indexOf("insert into system_alert"));
  });

  describe("create_extra_days_payout (Troy, 2026-10-17)", () => {
    const f = flat(fnDef(sql, "create_extra_days_payout"));

    it("refuses a call with no signed-in user", () => {
      expect(f).toContain("if v_uid is null then raise exception");
    });

    it("payroll tier at any home; home_director / compliance_manager only at their own homes", () => {
      expect(f).toContain("if not (select public.can_run_payout()) then");
      expect(f).toContain("public._has_functional_role(array['home_director','compliance_manager'])");
      expect(f).toMatch(/from user_facility_access ufa join facility f on f\.id = ufa\.facility_id and f\.llc_id = p_llc_id/);
      expect(f).toContain("ufa.user_id = v_uid");
      for (const t of ["schedule_assignment sa", "staff_role_assignment sra", "timecard tc"]) {
        expect(f).toContain(t);
      }
      expect(f).toContain("'you can only record extra days for staff at your own homes.' using errcode = '42501'");
      // No other role gets in.
      const roles = f.match(/_has_functional_role\(array\[[^\]]*\]\)/g);
      expect(roles).toEqual(["_has_functional_role(array['home_director','compliance_manager'])"]);
    });

    it("every check runs before the adjustment is written", () => {
      const ins = f.indexOf("insert into staff_payroll_adjustment");
      for (const k of ["if v_uid is null", "can_run_payout", "user_facility_access", "into v_approver"]) {
        expect(f.indexOf(k)).toBeGreaterThan(-1);
        expect(f.indexOf(k)).toBeLessThan(ins);
      }
    });

    it("approved_by comes from the signed-in user, never p_created_by", () => {
      expect(f).toContain("into v_approver from user_profile up where up.id = v_uid");
      expect(f).toContain("false, v_approver, p_service_date)");
      const body = f.slice(f.indexOf("as $function$"));
      expect(body).not.toContain("p_created_by,");
      expect(body.match(/p_created_by/g)).toHaveLength(1); // the comment that says it is ignored
    });

    it("the browser caller still binds: same parameter names", () => {
      const caller = fs.readFileSync(path.join(ROOT, "src/lib/payrollAdjustments.js"), "utf8");
      const call = caller.slice(caller.indexOf("rpc('create_extra_days_payout'"));
      for (const p of ["p_staff_id", "p_llc_id", "p_days", "p_note", "p_period_start", "p_period_end", "p_created_by", "p_service_date"]) {
        expect(call).toContain(`${p}:`);
        expect(fnDef(sql, "create_extra_days_payout").split("\n")[0]).toContain(p);
      }
    });
  });

  it("revokes EXECUTE from PUBLIC and anon on all four, and grants nothing", () => {
    for (const [n, s] of Object.entries(SIGS)) {
      expect(live).toContain(`REVOKE EXECUTE ON FUNCTION public.${n}${s} FROM PUBLIC, anon;`);
    }
    expect(live.match(/\brevoke\b/gi)).toHaveLength(4);
    expect(live).not.toMatch(/\bgrant\b/i);
    expect(live).not.toMatch(/\bFROM [^;]*\b(authenticated|service_role)\b/);
  });

  it("keeps the rollback grants", () => {
    expect(sql).toContain("-- GRANT EXECUTE ON FUNCTION public.get_staff_1099_totals(uuid) TO PUBLIC, anon;");
    expect(sql).toContain("-- GRANT EXECUTE ON FUNCTION public.payout_rate_type_at_home() TO anon;");
    expect(rollback).toContain("GRANT EXECUTE ON FUNCTION public.get_staff_1099_totals(uuid) TO PUBLIC, anon;");
    expect(rollback).toContain("GRANT EXECUTE ON FUNCTION public.payout_rate_type_at_home() TO anon;");
  });

  it("changes no table and no other function", () => {
    expect(live).not.toMatch(/\b(ALTER|CREATE|DROP) TABLE\b/i);
    expect(live).not.toMatch(/\bDROP FUNCTION\b/i);
    expect(live.match(/CREATE OR REPLACE FUNCTION public\.(\w+)/g).map((s) => s.split(".")[1]).sort())
      .toEqual([...NAMES].sort());
  });
});
