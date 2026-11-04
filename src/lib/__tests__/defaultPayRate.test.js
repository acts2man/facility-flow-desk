// Default pay rate per person + optional per-home override, the payout-prep
// warnings, and the three-group yellow box (owner decisions, 2026-11-04).
// Live proof: supabase/tests/default_pay_rate/ (dry run, rolled back).
import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { planRoleAssignmentSave, homeOverrideFor } from "@/lib/staffRoleRows";
import { dayConfirmationTotals, groupUnapproved, unapprovedGroup } from "@/lib/payoutDayConfirmation";
import { timecardHref, setRateHref, fmtDay } from "@/lib/payoutPrepWarnings";
import { detectIssues } from "@/lib/schedulingIssues";

vi.mock("@/lib/supabaseClient", () => ({ supabase: {} }));

const ROOT = process.cwd();
const MIG = fs.readFileSync(path.join(ROOT, "supabase/migrations/20261104162900_default_pay_rate.sql"), "utf8");
const fnBody = (name) => {
  const m = MIG.match(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\([\\s\\S]*?AS \\$function\\$([\\s\\S]*?)\\$function\\$`));
  return m ? m[1] : "";
};

describe("migration: one rate definition", () => {
  it("lookup order stays home row first, then the person's default", () => {
    expect(fnBody("payout_rate_at_home")).toContain("COALESCE(rr.pay_rate, st.pay_rate) AS pay_rate");
    expect(fnBody("payout_rate_at_home")).toContain("WHERE (SELECT public.can_run_payout()) OR current_user = 'postgres';");
  });

  it("the basis comes only from a home row that carries a rate", () => {
    expect(fnBody("payout_rate_type_at_home")).toContain("AND sra.pay_rate IS NOT NULL");
  });

  it("the three SECURITY DEFINER callers read payout_rate_at_home, not staff.pay_rate", () => {
    for (const fn of ["create_extra_days_payout", "check_orphaned_timesheet_links", "check_ach_enrollment_gaps"]) {
      const b = fnBody(fn);
      expect(b, fn).toContain("public.payout_rate_at_home()");
      expect(b, fn).not.toMatch(/coalesce\(s\.pay_rate/i);
      expect(b, fn).not.toMatch(/coalesce\(sra\.pay_rate/i);
    }
  });

  it("the preview's unapproved lines carry id, group, reason, rejection note; money untouched", () => {
    const b = fnBody("get_period_payout_preview");
    for (const k of ["'timecard_id', x.utid", "'rejection_note'", "'group'", "'reason'", "public.timecard_board_match("]) {
      expect(b).toContain(k);
    }
    expect(b).toContain("'Not on the board, cannot be approved'");
  });

  it("the new report functions are payroll tier only and never callable by anon", () => {
    for (const fn of ["get_missing_pay_rates", "get_timecard_overlaps"]) {
      expect(fnBody(fn)).toContain("if not (select public.can_run_payout()) then");
      expect(MIG).toMatch(new RegExp(`REVOKE ALL ON FUNCTION public\\.${fn}\\(date, date\\) FROM PUBLIC, anon;`));
    }
    expect(fnBody("get_timecard_overlaps")).toContain("and b.fid <> a.fid");
    expect(fnBody("get_timecard_overlaps")).toContain("a.ci < b.co and b.ci < a.co");
  });

  it("the data step touches active caregiver rows only and stops on conflicts", () => {
    expect(MIG).toContain("and sra.staff_role = 'caregiver'");
    expect(MIG).toContain("default pay rate migration STOPPED - nothing applied. Conflicting rates");
    expect(MIG).toContain("default pay rate migration STOPPED - nothing applied. A resolved rate would change");
    expect(MIG).not.toMatch(/delete\s+from\s+staff_role_assignment/i);
    // check d also compares against the OLD rule, snapshotted before section 1.
    expect(MIG.indexOf("CREATE TEMP TABLE _dpr_old")).toBeLessThan(MIG.indexOf("CREATE OR REPLACE FUNCTION public.payout_rate_at_home()"));
    expect(MIG).toContain("from _dpr_old o");
  });
});

describe("staff form save: default + optional home override", () => {
  const def = { pay_rate: 160, pay_rate_type: "daily" };
  const g = (home_rates) => ({ staff_role: "caregiver", facility_ids: ["h1", "h2"], home_rates });

  it("a blank home rate saves as NULL (uses the default)", () => {
    expect(homeOverrideFor(g({}), "h1", def)).toEqual({ pay_rate: null, pay_rate_type: null });
  });

  it("an override equal to the default saves as NULL, so a raised default reaches it", () => {
    expect(homeOverrideFor(g({ h1: { pay_rate: 160, pay_rate_type: "daily" } }), "h1", def))
      .toEqual({ pay_rate: null, pay_rate_type: null });
  });

  it("a rate equal to the default is KEPT when another role at that home has a rate", () => {
    const cg = { staff_role: "caregiver", facility_ids: ["h1"], home_rates: { h1: { pay_rate: 160, pay_rate_type: "daily" } } };
    const lic = { staff_role: "licensee", facility_ids: ["h1"], home_rates: { h1: { pay_rate: 100, pay_rate_type: "daily" } } };
    const { upserts } = planRoleAssignmentSave({
      roleGroups: [cg, lic], staffId: "s1", primaryGroup: cg, primaryFacilityId: "h1",
      loadedRows: [], includePay: true, defaultPay: def,
    });
    expect(upserts.find((r) => r.staff_role === "caregiver").pay_rate).toBe(160);
    expect(upserts.find((r) => r.staff_role === "licensee").pay_rate).toBe(100);
  });

  it("a different rate is kept for that home only", () => {
    const group = g({ h1: { pay_rate: 200, pay_rate_type: "daily" } });
    const { upserts } = planRoleAssignmentSave({
      roleGroups: [group], staffId: "s1", primaryGroup: group, primaryFacilityId: "h1",
      loadedRows: [], includePay: true, defaultPay: def,
    });
    expect(upserts.find((r) => r.facility_id === "h1").pay_rate).toBe(200);
    expect(upserts.find((r) => r.facility_id === "h2").pay_rate).toBeNull();
  });

  it("without payroll visibility no pay column is named at all", () => {
    const group = g({ h1: { pay_rate: 200 } });
    const { upserts } = planRoleAssignmentSave({
      roleGroups: [group], staffId: "s1", primaryGroup: group, primaryFacilityId: "h1",
      loadedRows: [], includePay: false, defaultPay: def,
    });
    upserts.forEach((r) => expect("pay_rate" in r).toBe(false));
  });

  it("the form writes the default to staff for payroll viewers only, when changed", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/components/workforce/StaffFormDialog.jsx"), "utf8");
    expect(src).toContain("Default pay rate");
    expect(src).toContain("Different rate at a specific home (optional)");
    expect(src).toMatch(/if \(nextRate !== \(staff\?\.pay_rate \?\? null\)\) staffPayload\.pay_rate = nextRate;/);
  });
});

describe("yellow box: three groups, $0.00, link to the card", () => {
  const rows = [{
    out_staff_id: "s1", worker: "Torika Cowa", unapproved_days: 1,
    unapproved_lines: [{ date: "2026-10-19", home: "#21 Golden Legacy Elderly Care", status: "rejected",
      timecard_id: "tc1", group: "not_on_board", reason: "Not on the board, cannot be approved",
      rejection_note: "torika was on her day off" }],
  }, {
    out_staff_id: "s2", worker: "Donnovan Williams Sr", unapproved_days: 1,
    unapproved_lines: [{ date: "2026-10-18", home: "#4 Golden Legacy Elderly Care III", status: "rejected",
      timecard_id: "tc2", group: "rejected", reason: "Rejected, needs the worker to resubmit or you to fix it",
      rejection_note: "wrong time card" }],
  }, {
    out_staff_id: "s3", worker: "Hope Brown", unapproved_days: 1,
    unapproved_lines: [{ date: "2026-10-28", home: "#20 Abounding Peace Elderly Care II", status: "pending",
      timecard_id: "tc3", group: "waiting", reason: "Waiting on approval" }],
  }];

  it("groups by the SQL's group, and never calls a rejected card 'waiting'", () => {
    const groups = groupUnapproved(dayConfirmationTotals(rows).unapproved);
    expect(groups.map((x) => [x.key, x.items.map((i) => i.worker)])).toEqual([
      ["not_on_board", ["Torika Cowa"]],
      ["rejected", ["Donnovan Williams Sr"]],
      ["waiting", ["Hope Brown"]],
    ]);
    expect(unapprovedGroup({ status: "rejected" })).toBe("rejected"); // line from before the migration
  });

  it("renders reason, rejection note, $0.00 and an Open timecard link", async () => {
    const { default: DayConfirmationSummary } = await import("@/components/payroll/DayConfirmationSummary");
    const html = renderToStaticMarkup(
      React.createElement(MemoryRouter, null, React.createElement(DayConfirmationSummary, { rows })));
    expect(html).toContain("Not on the board, not payable (1)");
    expect(html).toContain("Rejected, needs the worker or you (1)");
    expect(html).toContain("Waiting on approval (1)");
    expect(html).toContain("Rejection note: &quot;wrong time card&quot;");
    expect(html).toContain("$0.00");
    expect(html).toContain('href="/timesheets?timecard=tc2&amp;date=2026-10-18&amp;caregiver=Donnovan+Williams+Sr"');
    expect(html).not.toMatch(/waiting on approval —/i);
  });

  it("builds the links the warnings use", () => {
    expect(timecardHref({ timecardId: "x", date: "2026-10-17", worker: "A B" })).toBe("/timesheets?timecard=x&date=2026-10-17&caregiver=A+B");
    expect(setRateHref("s9")).toBe("/staff/s9?edit=pay");
    expect(fmtDay("2026-10-17")).toBe("10/17/2026");
  });
});

describe("scheduling board: no pay rate is decided per home", () => {
  const FAC = { h1: { id: "h1", name: "#2 Love and Serenity II" }, h2: { id: "h2", name: "#23 Vita Bella III" } };
  const HOMES = [FAC.h1, FAC.h2];
  const days = [{ iso: "2026-11-02" }];
  const staffById = { s1: { id: "s1", name: "Aliti Tove", status: "active", email: "a@x.com" } };
  const assignments = [
    { id: "a1", staff_id: "s1", facility_id: "h1", service_date: "2026-11-02", status: "scheduled" },
    { id: "a2", staff_id: "s1", facility_id: "h2", service_date: "2026-11-02", status: "scheduled" },
  ];
  const run = (set) => detectIssues({ assignments, staffById, facById: FAC, homes: HOMES, days, staffWithPayRate: set })
    .issues.filter((i) => i.type === "no_pay_rate");

  it("a default covers every home", () => {
    expect(run(new Set(["s1"]))).toHaveLength(0);
  });

  it("a rate at one home only flags the other home", () => {
    const hits = run(new Set(["s1@h1"]));
    expect(hits).toHaveLength(1);
    expect(hits[0].cells).toEqual(["h2|2026-11-02"]);
  });

  it("no rate anywhere flags both homes", () => {
    expect(run(new Set())[0].cells).toHaveLength(2);
  });
});
