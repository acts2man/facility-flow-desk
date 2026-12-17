import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  depositFlags,
  tabFor,
  countsByTab,
  itemsForTab,
  approvableMatchedIds,
  cleanLast4,
  parseAmount,
  amountsMatch,
  CHECK_DEPOSIT_RECEIPT_BUCKET,
} from "@/lib/checkDeposits";
import { CHECK_DEPOSIT_ROLES, canUseCheckDeposits, canAccess, CHECK_DEPOSITS_PATH } from "@/lib/permissions";
import { SIGN_ON_READ_BUCKETS } from "@/lib/storageUrls";

const MIGRATION = fs.readFileSync(
  path.resolve(__dirname, "../../../supabase/migrations/20261215163300_check_deposit_queue.sql"),
  "utf8",
);

function sqlRoles() {
  const body = MIGRATION.slice(MIGRATION.indexOf("function public.can_use_check_deposits()"));
  const m = body.match(/any\s*\(\s*array\[([^\]]+)\]/);
  return m[1].match(/'([a-z_]+)'/g).map((s) => s.replace(/'/g, "")).sort();
}

describe("check deposit access", () => {
  it("JS role list matches the SQL gate", () => {
    expect([...CHECK_DEPOSIT_ROLES].sort()).toEqual(sqlRoles());
  });
  it("a backup (additional) role gets in like the primary", () => {
    expect(canUseCheckDeposits("resident_services_coordinator", ["accounting_manager", "placement_agent"])).toBe(true);
    expect(canUseCheckDeposits("resident_services_coordinator", ["placement_agent"])).toBe(false);
    expect(canUseCheckDeposits("resident_services_coordinator", [])).toBe(false);
  });
  it("accountant and office manager seats get in, others do not", () => {
    expect(canUseCheckDeposits("accounting_manager")).toBe(true);
    expect(canUseCheckDeposits("office_manager")).toBe(true);
    expect(canUseCheckDeposits("executive_director")).toBe(true);
    expect(canUseCheckDeposits("app_manager")).toBe(true);
    for (const r of ["placement_agent", "caregiver", "home_director", "compliance_manager", "home_overseer", "resident_services_coordinator", null]) {
      expect(canUseCheckDeposits(r)).toBe(false);
    }
  });
  it("route gate follows the role list", () => {
    expect(CHECK_DEPOSITS_PATH).toBe("/check-deposits");
    expect(canAccess("placement_agent", "user", CHECK_DEPOSITS_PATH)).toBeFalsy();
    expect(canAccess("office_manager", "user", CHECK_DEPOSITS_PATH)).toBeTruthy();
  });
  it("receipt bucket is signed on read and private in the migration", () => {
    expect(SIGN_ON_READ_BUCKETS.has(CHECK_DEPOSIT_RECEIPT_BUCKET)).toBe(true);
    expect(MIGRATION).toMatch(/'check-deposit-receipts',\s*'check-deposit-receipts',\s*false/);
  });
  it("tables are locked and functions are not open to anon", () => {
    for (const t of ["check_deposit", "check_deposit_payment", "check_deposit_event"]) {
      expect(MIGRATION).toMatch(new RegExp(`alter table public\\.${t} enable row level security`));
    }
    expect(MIGRATION).not.toMatch(/using\s*\(\s*true\s*\)/i);
  });
});

describe("check deposit rules", () => {
  const base = {
    id: "a",
    status: "to_audit",
    expected_last4: ["3746"],
    expected_amount: 150.25,
    receipt_last4: "3746",
    receipt_amount: 150.25,
    llcs: [{ llc_id: "LLC-0007" }],
    deposited_by: "esther",
  };
  it("no flags when account and amount match", () => {
    expect(depositFlags(base)).toEqual([]);
  });
  it("flags the wrong account", () => {
    expect(depositFlags({ ...base, receipt_last4: "3856" }).map((f) => f.key)).toEqual(["wrong_account"]);
  });
  it("flags a different amount", () => {
    expect(depositFlags({ ...base, receipt_amount: 150 }).map((f) => f.key)).toEqual(["amount"]);
  });
  it("flags missing bank account, multi company and duplicate confirmation", () => {
    const keys = depositFlags({ ...base, expected_last4: [], llcs: [{}, {}], duplicate_confirmation: true }).map((f) => f.key);
    expect(keys).toEqual(["no_account", "multi_company", "duplicate"]);
  });
  it("nothing to flag before a receipt is recorded", () => {
    expect(depositFlags({ ...base, receipt_last4: null })).toEqual([]);
  });
  it("tabs", () => {
    expect(tabFor({ status: "approved" })).toBe("done");
    expect(tabFor({ status: "removed" })).toBe("done");
    expect(tabFor({ status: "problem" })).toBe("problem");
    const counts = countsByTab([{ status: "to_deposit" }, { status: "to_audit" }, { status: "approved" }]);
    expect(counts.to_deposit).toBe(1);
    expect(counts.to_audit).toBe(1);
    expect(counts.done).toBe(1);
  });
  it("audit tab puts flagged items first", () => {
    const flagged = { ...base, id: "b", receipt_last4: "9999" };
    expect(itemsForTab([base, flagged], "to_audit").map((i) => i.id)).toEqual(["b", "a"]);
  });
  it("bulk approve only takes matching items someone else deposited", () => {
    const flagged = { ...base, id: "b", receipt_last4: "9999" };
    const mine = { ...base, id: "c", deposited_by: "desiree" };
    expect(approvableMatchedIds([base, flagged, mine], "desiree")).toEqual(["a"]);
    expect(approvableMatchedIds([base], "esther")).toEqual([]);
  });
  it("input cleaning", () => {
    expect(cleanLast4("...3746")).toBe("3746");
    expect(parseAmount("$1,457.10")).toBe(1457.1);
    expect(amountsMatch(1457.1, "1457.10")).toBe(true);
    expect(amountsMatch(1457.1, 1457.11)).toBe(false);
  });
});
