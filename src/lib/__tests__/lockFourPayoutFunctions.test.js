// Pins 20261017035500_lock_four_payout_functions.sql (Fix C).
//
// Each function in the migration must be its live definition (kept verbatim in
// supabase/tests/lock_four_functions/rollback.sql, md5-checked against
// production below) with ONLY the edits listed in EDITS. The behaviour itself
// was proven against production in rolled-back transactions; the results are
// in the PR body. This keeps the guards, the home check and the grants from
// being edited away.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const ROOT = process.cwd();
const sql = fs.readFileSync(
  path.join(ROOT, "supabase/migrations/20261017035500_lock_four_payout_functions.sql"),
  "utf8",
);
const rollback = fs.readFileSync(
  path.join(ROOT, "supabase/tests/lock_four_functions/rollback.sql"),
  "utf8",
);
// Executable part only; the header comments are dropped.
const code = (s) =>
  s
    .split("\n")
    .filter((l) => !l.trimStart().startsWith("--"))
    .join("\n");
const live = code(sql);
const md5 = (s) => crypto.createHash("md5").update(s).digest("hex");

// pg_get_functiondef text: from the CREATE line to the closing $function$.
function fnDef(text, name) {
  const head = `CREATE OR REPLACE FUNCTION public.${name}(`;
  const start = text.indexOf(`\n${head}`) + 1;
  expect(start).toBeGreaterThan(0);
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

const PAYROLL_GUARD_1099 = `
    -- Payroll tier only; anyone else, and a call with no signed-in user, gets
    -- zero rows.
    AND (SELECT public.can_run_payout())`;

const EXTRA_DAYS_AUTH = `
  -- Payroll tier: any home. home_director / compliance_manager (primary role,
  -- active login): only a staff member at a home on their own
  -- user_facility_access list, within the paying LLC. Everyone else, and a
  -- call with no signed-in user, is refused.
  if not (select public.can_run_payout()) then
    if not exists (
      select 1
        from user_profile up
        join functional_assignment fa on lower(fa.user_email) = lower(up.email)
       where up.id = auth.uid()
         and up.is_active
         and public.normalize_role(fa.assigned_role) in ('home_director', 'compliance_manager')
    ) then
      raise exception 'Not authorized to record an Extra Days payout' using errcode = '42501';
    end if;
    if not exists (
      select 1
        from user_profile up
        join user_facility_access ufa on ufa.user_email = up.email
        join facility f on f.id = ufa.facility_id and f.llc_id = p_llc_id
       where up.id = auth.uid()
         and (exists (select 1 from staff_role_assignment sra
                       where sra.staff_id = p_staff_id and sra.facility_id = f.id
                         and sra.status = 'active')
              or exists (select 1 from schedule_assignment sa
                          where sa.staff_id = p_staff_id and sa.facility_id = f.id)
              or exists (select 1 from timecard tc
                          where tc.staff_id = p_staff_id and tc.facility_id = f.id))
    ) then
      raise exception 'You can only record Extra Days for staff at your own homes' using errcode = '42501';
    end if;
  end if;

  -- approved_by is the signed-in user, never the caller's text.
  select coalesce(nullif(concat_ws(' ', nullif(btrim(up.first_name), ''), nullif(btrim(up.last_name), '')), ''),
                  up.email)
    into v_actor
    from user_profile up where up.id = auth.uid();
`;

const ORPHAN_GUARD = `  -- Payroll tier only (can_run_payout), plus the two callers with no signed-in
  -- user: the daily pg_cron job check-orphaned-timesheet-links (runs as
  -- postgres, no SET ROLE, no JWT) and a service-role call. Inside SECURITY
  -- DEFINER current_user is always the owner, so the caller is read from the
  -- 'role' setting, which SET ROLE sets and a definer call leaves alone. This
  -- writes system_alert, so anyone else is refused.
  if not (select public.can_run_payout())
     and not (auth.uid() is null
              and (current_setting('role') = 'service_role'
                   or (current_setting('role') = 'none' and session_user = 'postgres'))) then
    raise exception 'Not authorized to run the orphaned timesheet link check' using errcode = '42501';
  end if;

`;

// [old, new] pairs applied in order to the live text; each old must occur once.
const EDITS = {
  get_staff_1099_totals: [
    [
      "AND cp.taxable_1099 = true\n",
      `AND cp.taxable_1099 = true${PAYROLL_GUARD_1099}\n`,
    ],
  ],
  create_extra_days_payout: [
    [
      "  v_adj_id uuid; v_batch_exists boolean; v_next_end date;\nbegin\n",
      `  v_adj_id uuid; v_batch_exists boolean; v_next_end date;\n  v_actor text;\nbegin${EXTRA_DAYS_AUTH}\n`,
    ],
    [
      "p_period_start, p_period_end, false, p_created_by, p_service_date)",
      "p_period_start, p_period_end, false, v_actor, p_service_date)",
    ],
  ],
  check_orphaned_timesheet_links: [
    ["begin\n  -- A link marked", `begin\n${ORPHAN_GUARD}  -- A link marked`],
  ],
  payout_rate_type_at_home: [
    [
      "  LEFT JOIN role_type rt ON rt.staff_id = st.id AND rt.facility_id = f.id;\n",
      "  LEFT JOIN role_type rt ON rt.staff_id = st.id AND rt.facility_id = f.id\n" +
        " -- Payroll tier only; anyone else, and a call with no signed-in user, gets\n" +
        " -- zero rows. generate_disbursement_batch (invoker) calls this as the payroll\n" +
        " -- user, so it still sees every row.\n" +
        " WHERE (SELECT public.can_run_payout());\n",
    ],
  ],
};

describe("Fix C: four payout functions locked down", () => {
  it("covers exactly the four functions", () => {
    expect(live.match(/CREATE OR REPLACE FUNCTION/g)).toHaveLength(4);
    expect(code(rollback).match(/CREATE OR REPLACE FUNCTION/g)).toHaveLength(4);
  });

  for (const name of Object.keys(EDITS)) {
    describe(name, () => {
      const before = fnDef(rollback, name);
      const after = fnDef(sql, name);

      it("the rollback file holds the live text", () => {
        expect(md5(before)).toBe(LIVE_MD5[name]);
      });

      it("is the live definition with only the listed edits", () => {
        let expected = before;
        for (const [o, n] of EDITS[name]) {
          expect(expected.split(o).length, o).toBe(2);
          expected = expected.replace(o, n);
        }
        expect(after).toBe(expected);
      });

      it("keeps signature, SECURITY DEFINER / INVOKER and search_path", () => {
        const hdr = (s) => s.slice(0, s.indexOf("AS $function$"));
        expect(hdr(after)).toBe(hdr(before));
      });
    });
  }

  it("(a) get_staff_1099_totals: payroll tier only, anon and PUBLIC lose EXECUTE", () => {
    expect(fnDef(sql, "get_staff_1099_totals")).toContain("AND (SELECT public.can_run_payout())");
    expect(live).toContain("REVOKE EXECUTE ON FUNCTION public.get_staff_1099_totals(uuid) FROM PUBLIC, anon;");
  });

  describe("(b) create_extra_days_payout", () => {
    const def = fnDef(sql, "create_extra_days_payout");
    const body = def.slice(def.indexOf("AS $function$"));

    it("deliberately no longer open to every signed-in user (owner decision 2026-10-17)", () => {
      expect(body).toContain("if not (select public.can_run_payout()) then");
      expect(body).toContain("in ('home_director', 'compliance_manager')");
      expect(body).toMatch(/raise exception 'Not authorized to record an Extra Days payout' using errcode = '42501'/);
    });

    it("home_director / Team Lead only at homes on their own user_facility_access list, in the paying LLC", () => {
      // Same definition the client uses (useAdjustmentScope.js) and
      // get_impersonation_context: user_facility_access by email.
      expect(body).toContain("join user_facility_access ufa on ufa.user_email = up.email");
      expect(body).toContain("join facility f on f.id = ufa.facility_id and f.llc_id = p_llc_id");
      expect(body).toMatch(/raise exception 'You can only record Extra Days for staff at your own homes' using errcode = '42501'/);
    });

    it("both refusals come before anything is written", () => {
      expect(body.indexOf("using errcode = '42501'")).toBeLessThan(body.indexOf("insert into staff_payroll_adjustment"));
      expect(body.lastIndexOf("using errcode = '42501'")).toBeLessThan(body.indexOf("insert into staff_payroll_adjustment"));
    });

    it("approved_by comes from the signed-in user; the caller's p_created_by is ignored", () => {
      expect(body).not.toContain("p_created_by");
      expect(body).toContain("false, v_actor, p_service_date)");
      expect(body).toContain("from user_profile up where up.id = auth.uid();");
      // Kept in the signature so existing callers (PayrollAdjustmentDialog) still resolve.
      expect(def).toContain("p_created_by text DEFAULT NULL::text");
    });

    it("grants are untouched (no anon/PUBLIC before or after)", () => {
      expect(live).not.toMatch(/(GRANT|REVOKE)[^;]*create_extra_days_payout/i);
    });
  });

  it("(c) check_orphaned_timesheet_links: payroll tier, cron and service_role only", () => {
    const body = fnDef(sql, "check_orphaned_timesheet_links").replace(/\s+/g, " ").toLowerCase();
    expect(body).toContain(
      "if not (select public.can_run_payout()) and not (auth.uid() is null and (current_setting('role') = 'service_role' or (current_setting('role') = 'none' and session_user = 'postgres'))) then raise exception",
    );
    // The guard runs before the alert writes.
    expect(body.indexOf("errcode = '42501'")).toBeLessThan(body.indexOf("insert into system_alert"));
    // authenticated keeps EXECUTE: the payroll tier calls it signed in.
    expect(live).not.toMatch(/(GRANT|REVOKE)[^;]*check_orphaned_timesheet_links/i);
  });

  it("(d) payout_rate_type_at_home: no rows outside the tier, anon loses EXECUTE, authenticated keeps it", () => {
    expect(fnDef(sql, "payout_rate_type_at_home")).toContain("WHERE (SELECT public.can_run_payout());");
    expect(live).toContain("REVOKE EXECUTE ON FUNCTION public.payout_rate_type_at_home() FROM PUBLIC, anon;");
  });

  it("revokes only from PUBLIC and anon, and grants nothing", () => {
    expect(live.match(/\bREVOKE\b/g)).toHaveLength(2);
    expect(live).not.toMatch(/\bGRANT\b/i);
    expect(live).not.toMatch(/\bFROM [^;]*\b(authenticated|service_role)\b/);
  });

  it("the rollback restores the old grants", () => {
    expect(rollback).toContain("GRANT EXECUTE ON FUNCTION public.get_staff_1099_totals(uuid) TO PUBLIC, anon;");
    expect(rollback).toContain("GRANT EXECUTE ON FUNCTION public.payout_rate_type_at_home() TO anon;");
  });
});
