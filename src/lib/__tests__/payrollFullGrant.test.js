import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { canAccess, hasPayoutPageGrant, hasFullPayrollGrant, FULL_PAYROLL_GRANT_TOKEN } from "@/lib/permissions";
import { buildNavGroups } from "@/lib/navConfig";
import { setPayRateVisibility } from "@/lib/payRateVisibility";
import { readTableFor, writeTableFor, sanitizeWritePayload } from "@/lib/staffTables";

const MIG = fs.readFileSync(
  path.join(process.cwd(), "supabase/migrations/20270103010000_payroll_page_grant_own_pay_block.sql"), "utf8");
const AUTH = fs.readFileSync(path.join(process.cwd(), "src/lib/AuthContext.jsx"), "utf8");

const PAYROLL_PAGES = [
  "/payout-preview", "/payout-runs", "/payments", "/loans", "/payroll-dashboard", "/contractor-disbursement-export",
  "/contractors", "/payout-summary", "/form-1099-report", "/form-1099-filing", "/transportation-payouts",
  "/placement-payouts", "/maintenance-payouts", "/payout-statements",
];
const full = [FULL_PAYROLL_GRANT_TOKEN];

describe("full Payroll grant (one named login)", () => {
  it("the token is the 'payroll' page my_payout_pages returns", () => {
    expect(FULL_PAYROLL_GRANT_TOKEN).toBe("payout-page:payroll");
    expect(MIG).toMatch(/\('payroll'\)/);
    expect(hasFullPayrollGrant(full)).toBe(true);
    expect(hasFullPayrollGrant([])).toBe(false);
  });

  it("opens every Payroll page for an accountant, and not ACH Setups", () => {
    for (const p of PAYROLL_PAGES) {
      expect(hasPayoutPageGrant(full, p)).toBe(true);
      expect(canAccess("accounting_manager", "user", p, [], full)).toBe(true);
      expect(canAccess("accounting_manager", "user", p, [], [])).toBe(p === "/civil-penalties");
    }
    expect(hasPayoutPageGrant(full, "/ach-setup")).toBe(false);
    expect(canAccess("accounting_manager", "user", "/ach-setup", [], full)).toBe(false);
  });

  it("the sidebar shows every Payroll item except ACH Setups", () => {
    const items = (buildNavGroups("accounting_manager", "user", [], full).find((g) => g.label === "Payroll")?.items || []).map((i) => i.path);
    for (const p of PAYROLL_PAGES) expect(items).toContain(p);
    expect(items).not.toContain("/ach-setup");
  });

  it("only the real login carries it; View as never does", () => {
    expect(AUTH).toMatch(/const fullPayrollGrant = !isImpersonating && payoutPageGrants\.includes\("payroll"\)/);
  });
});

describe("rates shown, staff writes stay on the editor views", () => {
  afterEach(() => setPayRateVisibility(false));
  it("reads the real staff tables but writes through the editor views", () => {
    setPayRateVisibility(true, false);
    expect(readTableFor("staff")).toBe("staff");
    expect(readTableFor("staff_role_assignment")).toBe("staff_role_assignment");
    expect(writeTableFor("staff")).toBe("staff_editor");
    expect(writeTableFor("staff_role_assignment")).toBe("staff_role_assignment_editor");
    expect(sanitizeWritePayload("staff", { first_name: "A", pay_rate: 10 })).toEqual({ first_name: "A" });
  });
  it("the payroll tier is unchanged (one argument = read and write)", () => {
    setPayRateVisibility(true);
    expect(writeTableFor("staff")).toBe("staff");
    expect(sanitizeWritePayload("staff", { pay_rate: 10 })).toEqual({ pay_rate: 10 });
  });
});

describe("migration safety", () => {
  it("rewrites exactly the 30 named payroll functions and checks the count", () => {
    expect(MIG).toMatch(/v_done <> 30/);
    expect(MIG).toMatch(/if v_n <> 1 then/);
  });
  it("never widens ACH, pay-rate editing, pay cycle or payroll adjustments approval gates", () => {
    const list = MIG.match(/unnest\(array\[([\s\S]*?)\]\)/)[1];
    for (const f of ["can_manage_ach_enrollment", "can_view_staff_pay", "can_manage_payroll_adjustments",
      "approval_pay_rate_apply", "approval_pay_rate_preview", "create_extra_days_payout", "revert_unbacked_paid_timecards",
      "placement_payout_backfill", "placement_report_summary"]) {
      expect(list).not.toMatch(new RegExp(`'${f}'`));
    }
  });
  it("blocks her own pay in the database, for every signed-in writer", () => {
    expect(MIG).toMatch(/before insert or update or delete on public\.contractor_payment/);
    expect(MIG).toMatch(/before insert or update or delete on public\.disbursement_entry/);
    expect(MIG).toMatch(/You cannot record a payment to yourself/);
    expect(MIG).toMatch(/if auth\.uid\(\) is null then/);
    expect(MIG).toMatch(/before insert or update or delete on public\.check_register/);
    expect(MIG).toMatch(/You cannot write a check to yourself/);
    expect(MIG).toMatch(/before insert or update on public\.vendor/);
    expect(MIG).toMatch(/You cannot give another vendor your own name or tax ID/);
  });
  it("policies follow the grant row, not the payout-page gate, and write nothing wider than the office manager", () => {
    expect(MIG).toMatch(/using \(\(select public\.payroll_full_grant_holder\(\)\)\)/);
    expect(MIG).not.toMatch(/on public\.timecard\s+for update/);
    expect(MIG).not.toMatch(/on public\.pay_period\s+for update/);
    expect(MIG).not.toMatch(/on public\.staff_payroll_adjustment\s+for insert/);
    expect(MIG).not.toMatch(/on public\.staff_loan(_installment)?\s+for all/);
    expect(MIG).toMatch(/Only the payroll tier can change a payroll adjustment/);
  });
  it("marking a run paid and closing a run stay with the payroll tier (they write time cards as the caller)", () => {
    expect(MIG).toMatch(/proname in \('payout_run_mark_paid', 'payout_run_close'\)/);
    expect(MIG).toMatch(/if p_mark_paid and not coalesce\(public\.can_run_payout\(\), false\) then/);
    expect(MIG).toMatch(/run guards not in place/);
  });
  it("the two busy tables each get their own file with a lock timeout", () => {
    for (const [f, t] of [["20270103010100_payroll_grant_staff_read", "staff"], ["20270103010200_payroll_grant_timecard_read", "timecard"]]) {
      const sql = fs.readFileSync(path.join(process.cwd(), `supabase/migrations/${f}.sql`), "utf8");
      expect(sql).toMatch(/^set local lock_timeout = '3s';/m);
      expect(sql).toMatch(new RegExp(`on public\\.${t}\\s+for select to authenticated`));
      expect(sql.match(/create policy/g)).toHaveLength(1);
    }
  });
  it("new tables are locked and carry no drop or delete text", () => {
    expect(MIG).toMatch(/revoke all on table public\.payroll_full_grant from public, anon, authenticated/);
    expect(MIG).toMatch(/revoke all on table public\.payroll_self_payee from public, anon, authenticated/);
    expect(MIG).not.toMatch(/\bdrop\s+(table|policy|trigger|function|constraint)/i);
    expect(MIG).not.toMatch(/delete\s+from/i);
    expect(MIG).toMatch(/^set local lock_timeout = '3s';/m);
  });
});
