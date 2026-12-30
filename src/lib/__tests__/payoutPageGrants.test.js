import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { canAccess, PAYOUT_PAGE_PATHS, payoutPageToken, hasPayoutPageGrant } from "@/lib/permissions";

const MIG = fs.readFileSync(
  path.join(process.cwd(), "supabase/migrations/20261231135500_payout_page_grants.sql"), "utf8");
const allTokens = Object.keys(PAYOUT_PAGE_PATHS).map(payoutPageToken);

describe("side payout page grants", () => {
  it("page keys match the table CHECK", () => {
    const m = MIG.match(/check \(page in \(([^)]*)\)\)/);
    const sqlPages = m[1].split(",").map((s) => s.trim().replace(/'/g, "")).sort();
    expect(sqlPages).toEqual(Object.keys(PAYOUT_PAGE_PATHS).sort());
  });

  it("a granted accountant opens the three pages and no other payroll page", () => {
    for (const p of Object.values(PAYOUT_PAGE_PATHS)) {
      expect(canAccess("accounting_manager", "user", p, [], allTokens)).toBe(true);
      expect(canAccess("accounting_manager", "user", p, [], [])).toBe(false);
    }
    for (const p of ["/payout-preview", "/payout-runs", "/payments", "/contractors", "/form-1099-report", "/payroll-dashboard"]) {
      expect(canAccess("accounting_manager", "user", p, [], allTokens)).toBe(false);
    }
  });

  it("one page's grant does not open another", () => {
    const only = [payoutPageToken("maintenance")];
    expect(canAccess("accounting_manager", "user", "/maintenance-payouts", [], only)).toBe(true);
    expect(canAccess("accounting_manager", "user", "/placement-payouts", [], only)).toBe(false);
    expect(hasPayoutPageGrant(only, "/transportation-payouts")).toBe(false);
    expect(hasPayoutPageGrant(only, "/maintenance-payouts")).toBe(true);
  });

  it("the payroll tier is unchanged", () => {
    for (const r of ["executive_director", "office_manager", "app_manager"]) {
      for (const p of Object.values(PAYOUT_PAGE_PATHS)) expect(canAccess(r, "user", p, [], [])).toBe(true);
    }
  });

  it("the migration rewrites only the named functions, never the backfill or report", () => {
    expect(MIG).not.toMatch(/'placement_payout_backfill'/);
    expect(MIG).not.toMatch(/'placement_report_summary'/);
    expect(MIG).toMatch(/v_done <> 20/);
    expect(MIG).toMatch(/revoke all on table public\.payout_page_grant from public, anon, authenticated/);
  });
});

import { buildNavGroups } from "@/lib/navConfig";
describe("sidebar for a granted login", () => {
  it("adds exactly the three payout items under Payroll, nothing else", () => {
    const extra = ["resident_services_coordinator", "placement_agent"];
    const paths = (tabs) => (buildNavGroups("accounting_manager", "user", extra, tabs).find((g) => g.label === "Payroll")?.items || []).map((i) => i.path);
    const before = paths([]);
    const after = paths(allTokens);
    expect(after.filter((p) => !before.includes(p)).sort()).toEqual(Object.values(PAYOUT_PAGE_PATHS).sort());
    expect(before.filter((p) => !after.includes(p))).toEqual([]);
  });
});

import { payeeNoticeUnknown } from "@/lib/paymentDecisions";
describe("ACH hint for a page-only login", () => {
  it("says it can't tell, never 'no payee'", () => {
    const n = payeeNoticeUnknown({ workerName: "A B", companyName: "Co" });
    expect(n.state).toBe("unknown");
    expect(n.title).toMatch(/can't check/);
    expect(n.title).not.toMatch(/No ACH payee/);
  });
  it("the transport pay dialog skips the ACH read for non-payroll seats", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/components/transportation/RecordTransportPayoutDialog.jsx"), "utf8");
    expect(src).toMatch(/enabled: open && canReadAch &&/);
    expect(src).toMatch(/!canReadAch\s*\?\s*payeeNoticeUnknown/);
  });
});
