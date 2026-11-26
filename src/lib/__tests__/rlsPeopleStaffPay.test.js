// People lane PR 2: pay columns on staff / staff_role_assignment are enforced in the database, not only hidden in the browser.
import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { makeSupabaseEntities } from "@/api/supabaseEntities";
import { PAY_RATE_STRIP_COLUMNS, setPayRateVisibility } from "@/lib/payRateVisibility";
import { canViewPayRates } from "@/lib/permissions";
import {
  PAY_ONLY_COLUMNS, readTableFor, writeTableFor, sanitizeWritePayload, filterHasPayRate,
} from "@/lib/staffTables";

const ROOT = path.resolve(__dirname, "../../..");
const migFile = fs.readdirSync(path.join(ROOT, "supabase/migrations")).find((f) => f.endsWith("_rls_people_staff_pay.sql"));
const MIG = fs.readFileSync(path.join(ROOT, "supabase/migrations", migFile), "utf8");
const SQL = MIG.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const PROOF = fs.readFileSync(path.join(ROOT, "supabase/tests/rls_people_staff_pay/01_rollback_test.sql"), "utf8");
const RB = fs.readFileSync(path.join(ROOT, "supabase/rollbacks", migFile.replace("_rls_people_staff_pay", "_rollback_rls_people_staff_pay")), "utf8");
const DASH = fs.readFileSync(path.join(ROOT, "src/pages/Dashboard.jsx"), "utf8");

const viewBody = (name) => { const a = SQL.indexOf(`view public.${name}`); return SQL.slice(a, SQL.indexOf(";", a)); };
const colsOf = (name) => viewBody(name).replace(/\s+/g, " ").replace(/^.*?select /i, "").replace(/ from public\..*$/i, "")
  .split(",").map((c) => c.trim().split(/\s+as\s+/i).pop().trim()).filter(Boolean);

describe("pay columns are enforced in the database", () => {
  it("is stamped after every open PR and the live ledger seen on 2026-11-26 (20261126015000) and after people PR 1", () => {
    expect(migFile.slice(0, 14) > "20261126020240").toBe(true);
  });

  it("the pay-seat test is exactly canViewPayRates()", () => {
    const roles = [...SQL.slice(SQL.indexOf("function public.can_view_staff_pay")).match(/in \(([^)]*)\)/)[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
    const app = ["app_manager", "executive_director", "office_manager", "compliance_manager", "accounting_manager", "home_director",
      "resident_services_coordinator", "placement_agent", "it_department", "caregiver", "home_admin"].filter((r) => canViewPayRates(r)).sort();
    expect(roles).toEqual(app);
  });

  it("the real tables carry no open policy: one policy per command, all on can_view_staff_pay()", () => {
    expect(SQL).not.toMatch(/using \(true\)|with check \(true\)/);
    for (const t of ["staff", "staff_role_assignment"]) {
      for (const cmd of ["select", "insert", "update", "delete"]) {
        expect(SQL).toMatch(new RegExp(`create policy ${t}_${cmd} on public\\.${t} for ${cmd} to authenticated`));
      }
      expect(SQL).toMatch(new RegExp(`drop policy if exists authenticated_all on public\\.${t}`));
      expect(SQL).toMatch(new RegExp(`revoke all on public\\.${t} from public, anon`));
      expect(SQL).toMatch(new RegExp(`revoke truncate, references, trigger on public\\.${t} from authenticated`));
    }
  });

  it("no view exposes a pay column, and the client list covers everything the browser strip already covers", () => {
    for (const v of ["staff_directory", "staff_editor"]) for (const c of PAY_ONLY_COLUMNS.staff) expect(colsOf(v)).not.toContain(c);
    for (const v of ["staff_role_assignment_directory", "staff_role_assignment_editor"]) for (const c of PAY_ONLY_COLUMNS.staff_role_assignment) expect(colsOf(v)).not.toContain(c);
    for (const c of PAY_RATE_STRIP_COLUMNS.staff) expect(PAY_ONLY_COLUMNS.staff).toContain(c);
    for (const c of PAY_RATE_STRIP_COLUMNS.staff_role_assignment) expect(PAY_ONLY_COLUMNS.staff_role_assignment).toContain(c);
    expect(PAY_ONLY_COLUMNS.staff).toContain("tax_id_last4");
    // the proof lists the same sensitive columns
    for (const c of PAY_ONLY_COLUMNS.staff) expect(PROOF).toContain(`'${c}'`);
  });

  it("the directory adds only yes/no flags; the editor views are plain columns gated in their own WHERE with a check option", () => {
    expect(colsOf("staff_directory")).toEqual(expect.arrayContaining(["has_pay_rate", "has_payment_method", "has_tax_id"]));
    expect(colsOf("staff_role_assignment_directory")).toContain("has_pay_rate");
    for (const v of ["staff_editor", "staff_role_assignment_editor"]) {
      expect(viewBody(v)).toMatch(/where public\.can_edit_staff_nonpay\(\)\s+with cascaded check option/);
      expect(colsOf(v).some((c) => c.startsWith("has_"))).toBe(false);
    }
    expect(SQL).not.toMatch(/security_invoker\s*=\s*true/); // owner-rights on purpose; the header says why
    expect(MIG).toMatch(/NOT security_invoker on purpose/);
  });

  it("anon / PUBLIC get nothing on any new object, and the definer functions revoke them", () => {
    expect(SQL).toMatch(/revoke all on public\.staff_directory, public\.staff_role_assignment_directory, public\.staff_editor, public\.staff_role_assignment_editor\s+from public, anon/);
    for (const fn of ["can_view_staff_pay", "can_edit_staff_nonpay"]) expect(SQL).toMatch(new RegExp(`revoke all on function public\\.${fn}\\(\\)\\s+from public, anon`));
    expect(SQL).toMatch(/grant select on public\.staff_directory, public\.staff_role_assignment_directory to authenticated/);
  });

  it("no new view keeps the default privileges: authenticated is reset, then given exactly what it needs", () => {
    expect(SQL).toMatch(/from public, anon, authenticated;\s*grant select on public\.staff_directory, public\.staff_role_assignment_directory to authenticated, service_role;\s*grant select, insert, update, delete on public\.staff_editor, public\.staff_role_assignment_editor to authenticated, service_role;/);
    expect(viewBody("staff_editor")).toMatch(/security_barrier = true/);
    expect(viewBody("staff_role_assignment_editor")).toMatch(/security_barrier = true/);
    expect(SQL).toMatch(/revoke all on function public\.block_schedule_for_do_not_rehire\(\) from public, anon/);
    expect(PROOF).toMatch(/has_table_privilege\('authenticated','public\.'\|\|rel,c\)/);
    expect(RB).toMatch(/grant maintain on public\.staff to authenticated, anon/);
    expect(RB).toMatch(/to authenticated, anon;/);
  });

  it("the do-not-rehire scheduling guard becomes SECURITY DEFINER so it cannot fail open", () => {
    expect(SQL).toMatch(/alter function public\.block_schedule_for_do_not_rehire\(\) security definer/);
    expect(SQL).toMatch(/alter function public\.block_schedule_for_do_not_rehire\(\) set search_path = public/);
    expect(RB).toMatch(/security invoker/);
  });

  it("flags the money review in the file itself", () => {
    expect(MIG).toMatch(/INDEPENDENT REVIEW REQUIRED BEFORE MERGE/);
  });

  it("the proof and rollback exist and the proof always rolls back", () => {
    expect(PROOF).toMatch(/raise exception 'PEOPLE-STAFF-PAY PROOF/);
    for (const seat of ["caregiver", "home_admin", "home_director", "it_department", "home_director_workforce"]) expect(PROOF).toContain(`'${seat}'`);
    expect(fs.existsSync(path.join(ROOT, "supabase/migrations", migFile.replace("_rls_people_staff_pay", "_rollback_rls_people_staff_pay")))).toBe(false);
  });
});

describe("the browser reads and writes the right object for each seat", () => {
  const calls = [];
  const fakeSupabase = () => {
    const rec = (table) => {
      const q = { table, ops: [] };
      const chain = new Proxy(q, {
        get(t, p) {
          if (p === "then") return (res) => res({ data: [], error: null, count: 0 });
          return (...a) => { t.ops.push([p, a]); return chain; };
        },
      });
      calls.push(q);
      return chain;
    };
    return { from: (t) => rec(t) };
  };
  beforeEach(() => { calls.length = 0; });

  it("a pay seat keeps the real tables", async () => {
    setPayRateVisibility(true);
    const e = makeSupabaseEntities(fakeSupabase());
    await e.Staff.list(); await e.StaffRoleAssignment.filter({ staff_id: "1" });
    await e.Staff.update("1", { pay_rate: 12 });
    expect(calls.map((c) => c.table)).toEqual(["staff", "staff_role_assignment", "staff"]);
    expect(readTableFor("staff")).toBe("staff");
    expect(writeTableFor("staff_role_assignment")).toBe("staff_role_assignment");
  });

  it("every other seat reads the directory views and writes through the editor views, minus pay keys", async () => {
    setPayRateVisibility(false);
    const e = makeSupabaseEntities(fakeSupabase());
    await e.Staff.list(); await e.Staff.get("1"); await e.Staff.count({}); await e.StaffRoleAssignment.list();
    expect(calls.map((c) => c.table)).toEqual(["staff_directory", "staff_directory", "staff_directory", "staff_role_assignment_directory"]);
    calls.length = 0;
    await e.Staff.update("1", { first_name: "A", pay_rate: 99, tax_id_last4: "1234", payment_method: "ach" }).catch(() => {});
    const upd = calls.find((c) => c.table === "staff_editor");
    expect(upd).toBeTruthy();
    const sent = upd.ops.find(([op]) => op === "update")[1][0];
    expect(sent).toEqual({ first_name: "A" });
    expect(sanitizeWritePayload("staff_role_assignment", { staff_id: "1", pay_rate: 5, pay_rate_type: "daily" })).toEqual({ staff_id: "1" });
    // tables other than the two staff tables are untouched
    expect(readTableFor("resident")).toBe("resident");
    expect(sanitizeWritePayload("resident", { pay_rate: 1 })).toEqual({ pay_rate: 1 });
  });

  it("'has a pay rate' is a yes/no filter for non-pay seats and never selects the amount", () => {
    const seen = [];
    const q = { not: (...a) => { seen.push(["not", a]); return q; }, eq: (...a) => { seen.push(["eq", a]); return q; } };
    setPayRateVisibility(true); filterHasPayRate(q);
    setPayRateVisibility(false); filterHasPayRate(q);
    expect(seen).toEqual([["not", ["pay_rate", "is", null]], ["eq", ["has_pay_rate", true]]]);
  });
});

describe("the home screen no longer loads people tables for a seat with its own dashboard", () => {
  it("every fallback query in Dashboard.jsx is disabled when RoleDashboard exists", () => {
    const block = DASH.slice(DASH.indexOf("const RoleDashboard = ROLE_DASHBOARDS[functionalRole];"), DASH.indexOf("if (RoleDashboard) return"));
    const queries = block.match(/useQuery\(\{[^\n]*\}\);/g) || [];
    expect(queries.length).toBeGreaterThanOrEqual(10);
    for (const q of queries) expect(q).toContain("enabled: !RoleDashboard");
  });
});
