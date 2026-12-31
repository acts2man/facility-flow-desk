import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  STATUSES, statusLabel, defaultRange, visibleRows, summarize, EXPORT_HEADERS, exportRow,
} from "@/lib/checksNotInBank";
import { canAccess } from "@/lib/permissions";

const MIG = fs.readFileSync(
  path.resolve(__dirname, "../../../supabase/migrations/20270103040000_checks_not_in_bank_report.sql"), "utf8");

describe("checks not in bank: client rules agree with the SQL function", () => {
  it("every status the function can return has a label, and no label is invented", () => {
    const grading = MIG.slice(MIG.indexOf("then 'amount_match'") - 80, MIG.indexOf("end g_status"));
    const sqlStatuses = new Set([...grading.matchAll(/(?:then|else) '([a-z_]+)'/g)].map((m) => m[1]));
    for (const s of STATUSES) expect(sqlStatuses.has(s.key)).toBe(true);
    for (const s of sqlStatuses) expect(STATUSES.some((x) => x.key === s)).toBe(true);
  });

  it("the function only reads and is locked down", () => {
    const body = MIG.toLowerCase();
    expect(body).toMatch(/security invoker/);
    expect(body).toMatch(/set search_path = public, pg_temp/);
    expect(body).toMatch(/can_use_billing_money_tables\(\)/);
    expect(body).toMatch(/revoke all on function public\.checks_not_in_bank_report\(date, date, text, boolean\) from public, anon/);
    for (const verb of ["insert into", "update public.", "delete from", "truncate"]) expect(body).not.toContain(verb);
  });
});

describe("page helpers", () => {
  const rows = [
    { status: "amount_match", amount: 100, check_date: "2026-10-02", check_number: "1" },
    { status: "not_found", amount: 50.1, check_date: "2026-11-02", check_number: "2" },
    { status: "not_found", amount: 25.2, check_date: "2026-10-02", check_number: "3" },
    { status: "electronic", amount: 10, check_date: "2026-10-01", check_number: "01-9" },
  ];

  it("defaults to the last 90 days", () => {
    expect(defaultRange("2026-12-30")).toEqual({ from: "2026-10-01", to: "2026-12-30" });
  });

  it("hides same-amount matches unless asked, and sorts by group then date", () => {
    expect(visibleRows(rows).map((r) => r.check_number)).toEqual(["3", "2", "01-9"]);
    expect(visibleRows(rows, { includeMatches: true }).map((r) => r.check_number)).toEqual(["3", "2", "01-9", "1"]);
    expect(visibleRows(rows, { status: "electronic" }).map((r) => r.check_number)).toEqual(["01-9"]);
  });

  it("totals each group", () => {
    expect(summarize(rows)).toEqual([
      { key: "not_found", label: statusLabel("not_found"), tone: "red", count: 2, total: 75.3 },
      { key: "electronic", label: statusLabel("electronic"), tone: "gray", count: 1, total: 10 },
      { key: "amount_match", label: statusLabel("amount_match"), tone: "green", count: 1, total: 100 },
    ]);
  });

  it("export rows line up with the headers", () => {
    expect(exportRow(rows[1])).toHaveLength(EXPORT_HEADERS.length);
  });
});

describe("access follows Deposit Matching", () => {
  it.each(["accounting_manager", "resident_services_coordinator", "executive_director", "app_manager", "caregiver", "placement_agent", "home_overseer"])(
    "%s: same answer as /deposit-matching",
    (role) => {
      expect(canAccess(role, "user", "/checks-not-in-bank")).toBe(canAccess(role, "user", "/deposit-matching"));
      expect(canAccess(role, "user", "/checks-not-in-bank", [], ["Finance"])).toBe(canAccess(role, "user", "/deposit-matching", [], ["Finance"]));
    },
  );
});
