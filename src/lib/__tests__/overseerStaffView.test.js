// Administrator Overseer staff scope: migration 20261204014000_overseer_staff_directory_scope.sql.
// Owner decisions (2026-12-04): she sees only the people at HER homes, and only name, phone and email (plus the role / status / aka names
// the scheduling board needs); everything else in the two directory views is blank for her; every other role is unchanged.
// These tests pin the migration TEXT (what it can and cannot do). The behaviour is proven on live by the rolled-back batch in
// supabase/tests/overseer_staff_view (PROOF_RESULT.txt), which compares every other seat before and after.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const MIGS = path.join(ROOT, "supabase/migrations");
const file = fs.readdirSync(MIGS).find((f) => f.endsWith("_overseer_staff_directory_scope.sql"));
const SQL = fs.readFileSync(path.join(MIGS, file), "utf8");
const CODE = SQL.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const STAFF_COLUMNS = [
  "id", "first_name", "last_name", "role", "assigned_facility_id", "status", "pto_eligible", "tax_id_type", "contact_email", "contact_phone",
  "profile_image_url", "notes", "legacy_base44_id", "created_at", "updated_at", "aka_names", "needs_facility_assignment", "esign_consent_at",
  "do_not_rehire", "do_not_rehire_reason", "do_not_rehire_by", "do_not_rehire_at", "email_bounced_at", "email_bounce_reason", "email_bounce_detail",
  "email_bounce_count", "email_last_bounce_at", "email_delivery_delayed_at", "has_pay_rate", "has_payment_method", "has_tax_id",
];
const ROLE_COLUMNS = ["id", "staff_id", "facility_id", "staff_role", "is_primary", "status", "legacy_base44_id", "created_at", "updated_at", "has_pay_rate"];
// What an overseer may read from staff_directory: plain, unmasked columns (assigned_facility_id is masked to HER homes).
const OVERSEER_PLAIN = ["id", "first_name", "last_name", "role", "status", "aka_names", "contact_email", "contact_phone"];

function splitTop(text) {
  const out = []; let depth = 0; let cur = "";
  for (const ch of text) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { out.push(cur.trim()); cur = ""; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
function selectItems(viewName, fromRe) {
  const start = CODE.indexOf(`create or replace view public.${viewName} as`);
  const afterSelect = CODE.indexOf("select", start) + "select".length;
  const from = CODE.slice(afterSelect).search(fromRe);
  return splitTop(CODE.slice(afterSelect, afterSelect + from));
}
const nameOf = (item) => { const m = item.match(/\bas\s+([a-z_0-9]+)\s*$/i); return m ? m[1] : item.replace(/^[a-z]+\./, ""); };
const whereOf = (viewName) => {
  const start = CODE.indexOf(`create or replace view public.${viewName} as`);
  const rest = CODE.slice(start);
  const w = rest.indexOf("\n where ");
  const end = rest.indexOf(";", w);
  return rest.slice(w, end);
};

describe("migration shape", () => {
  it("is stamped after the hold / transport migration (20261204013100) and the live ledger max read 2026-12-04 (20261203172000)", () => {
    const v = Number(file.slice(0, 14));
    expect(v).toBeGreaterThanOrEqual(20261204014000);
    expect(v).toBeGreaterThan(20261204013100);
  });
  it("creates exactly one function and replaces exactly two views, and changes nothing else", () => {
    const creates = [...CODE.matchAll(/create (?:or replace )?(function|view|table|policy|trigger|index)\s+([a-z_.]+)/gi)].map((m) => `${m[1].toLowerCase()} ${m[2]}`);
    expect(creates.sort()).toEqual(["function public.overseer_schedule_homes", "view public.staff_directory", "view public.staff_role_assignment_directory"].sort());
    expect(CODE).not.toMatch(/\bdrop\b|\btruncate\b|\bdelete\s+from\b|\balter\s+table\b|\binsert\s+into\b|\bupdate\s+public\./i);
    expect(CODE).not.toMatch(/security_invoker|security_barrier/i);
  });
  it("only touches grants on the one new function (the views keep their owner, privileges and options)", () => {
    const grants = [...CODE.matchAll(/\b(?:grant|revoke)\b[^;]*;/gi)].map((m) => m[0]);
    expect(grants).toHaveLength(2);
    for (const g of grants) expect(g).toContain("public.overseer_schedule_homes()");
    expect(CODE).toContain("revoke all on function public.overseer_schedule_homes() from public, anon;");
    expect(CODE).toContain("grant execute on function public.overseer_schedule_homes() to authenticated, service_role;");
  });
  it("the wrapper is the same definition PR #1395 adds, so the two PRs merge in either order", () => {
    const body = "select case when public.overseer__is_overseer()\n              then coalesce(array(select public.overseer__my_homes()), '{}'::uuid[])\n              else '{}'::uuid[] end";
    expect(CODE).toContain(body);
    expect(CODE).toMatch(/language sql\s+stable\s+security definer\s+set search_path to 'public'/);
    // Once #1395's file is on main, its copy must be byte-identical (a drift would make the second file to merge change the function).
    const other = fs.readdirSync(MIGS).find((f) => f.endsWith("_overseer_schedule_read.sql"));
    if (other) {
      const o = fs.readFileSync(path.join(MIGS, other), "utf8");
      const grab = (t) => t.slice(t.indexOf("create or replace function public.overseer_schedule_homes()"), t.indexOf("$$;", t.indexOf("create or replace function public.overseer_schedule_homes()")) + 3);
      expect(grab(SQL)).toBe(grab(o));
    }
  });
  it("calls the central homes function only through the wrapper (a view cannot call overseer__my_homes as a signed-in user)", () => {
    const views = CODE.slice(CODE.indexOf("create or replace view public.staff_directory"));
    expect(views).not.toContain("overseer__my_homes");
    expect(views).not.toContain("overseer__is_overseer");
    expect(views).toContain("public.overseer_schedule_homes()");
    expect(views).toContain("public.overseer_lock_applies()");
  });
  it("does not build the 7-day grace, a staff-only homes function, or a log table", () => {
    expect(CODE).not.toMatch(/grace|user_facility_access|_ended|removed_at/i);
    expect(SQL).toMatch(/NOT BUILT YET/);
  });
});

describe("staff_directory", () => {
  const items = selectItems("staff_directory", /\n\s+from public\.staff s/);
  it("keeps exactly the same 31 columns in the same order", () => {
    expect(items.map(nameOf)).toEqual(STAFF_COLUMNS);
  });
  it("for an overseer only the allowed columns are plain; every other column is NULL for her (assigned_facility_id only at her homes)", () => {
    for (const item of items) {
      const n = nameOf(item);
      if (OVERSEER_PLAIN.includes(n)) {
        expect(item, n).toBe(`s.${n}`);
      } else if (n === "assigned_facility_id") {
        expect(item).toContain("s.assigned_facility_id = any ((select public.overseer_schedule_homes())::uuid[])");
        expect(item).toContain("then s.assigned_facility_id end");
      } else {
        expect(item, n).toMatch(/^case when \(select public\.overseer_lock_applies\(\)\) then null/);
      }
    }
  });
  it("still applies each existing seat gate AFTER the overseer mask (a gated column stays gated for everyone else)", () => {
    const gate = { tax_id_type: "can_see_staff_tax_id_type", notes: "can_see_staff_notes", do_not_rehire: "can_see_staff_dnr_flag", do_not_rehire_reason: "can_see_staff_dnr_detail",
      do_not_rehire_by: "can_see_staff_dnr_detail", do_not_rehire_at: "can_see_staff_dnr_detail", email_bounced_at: "can_see_staff_email_bounce", email_bounce_count: "can_see_staff_email_bounce" };
    for (const item of items) {
      const n = nameOf(item);
      if (gate[n]) expect(item, n).toContain(`when (select public.${gate[n]}()) then s.${n} end`);
    }
  });
  it("pay is never selected: no pay_rate / payment_method / tax_id_last4 value leaves the view, only the three yes/no flags", () => {
    const flagItems = items.filter((i) => /pay_rate|payment_method|tax_id_last4/.test(i)).map(nameOf);
    expect(flagItems).toEqual(["has_pay_rate", "has_payment_method", "has_tax_id"]);
    for (const i of items.filter((x) => /pay_rate|payment_method|tax_id_last4/.test(x))) expect(i).toMatch(/is not null|<> ''/);
  });
  it("row rule: everyone except a locked overseer keeps every row; she gets assigned OR active role row OR shift this pay period, at her homes", () => {
    const w = whereOf("staff_directory");
    expect(w).toMatch(/where case when \(select public\.overseer_lock_applies\(\)\)\s+then \(/);
    expect(w).toMatch(/else true end;?$/);
    expect(w).toContain("s.assigned_facility_id = any ((select public.overseer_schedule_homes())::uuid[])");
    expect(w).toMatch(/from public\.staff_role_assignment r[\s\S]*r\.status = 'active'[\s\S]*r\.facility_id = any \(\(select public\.overseer_schedule_homes\(\)\)::uuid\[\]\)/);
    expect(w).toMatch(/from public\.schedule_assignment sa[\s\S]*sa\.facility_id = any \(\(select public\.overseer_schedule_homes\(\)\)::uuid\[\]\)/);
    expect(w).toContain("sa.service_date >=");
    expect(w).toContain("sa.service_date <=");
    expect(w).toContain("'America/Los_Angeles'");
    expect(w).toContain("from public.pay_cycle_setting a where a.id = 1");
    // get_pay_period() is SECURITY INVOKER and reads a table an overseer cannot read; it must not be called from the view.
    expect(w).not.toContain("get_pay_period");
  });
});

describe("staff_role_assignment_directory", () => {
  const items = selectItems("staff_role_assignment_directory", /\n\s+from public\.staff_role_assignment r/);
  it("keeps exactly the same 10 columns in the same order", () => {
    expect(items.map(nameOf)).toEqual(ROLE_COLUMNS);
  });
  it("blanks old id, timestamps and the pay flag for her; the six ids and labels stay", () => {
    for (const item of items) {
      const n = nameOf(item);
      if (["legacy_base44_id", "created_at", "updated_at", "has_pay_rate"].includes(n)) expect(item, n).toMatch(/^case when \(select public\.overseer_lock_applies\(\)\) then null/);
      else expect(item, n).toBe(`r.${n}`);
    }
  });
  it("rows: all for everyone else; for her only ACTIVE rows at her own homes", () => {
    const w = whereOf("staff_role_assignment_directory");
    expect(w).toContain("r.status = 'active'");
    expect(w).toContain("r.facility_id = any ((select public.overseer_schedule_homes())::uuid[])");
    expect(w).toMatch(/else true end;?$/);
  });
});

describe("rollback and proof are committed", () => {
  const stamp = file.slice(0, 14);
  const rbDir = path.join(ROOT, "supabase/rollbacks");
  it("the rollback sits OUTSIDE supabase/migrations, restores both plain projections, and keeps the wrapper function", () => {
    expect(fs.existsSync(path.join(MIGS, `${stamp}_rollback_overseer_staff_directory_scope.sql`))).toBe(false);
    const rb = fs.readFileSync(path.join(rbDir, `${stamp}_rollback_overseer_staff_directory_scope.sql`), "utf8");
    expect(rb).toMatch(/from public\.staff;/);
    expect(rb).toMatch(/from public\.staff_role_assignment;/);
    expect(rb).not.toMatch(/drop function/i);
    expect(rb).not.toContain("overseer_lock_applies");
  });
  it("PROOF_RESULT.txt records a clean run: 0 FAIL, and the ten other seats identical", () => {
    const r = fs.readFileSync(path.join(ROOT, "supabase/tests/overseer_staff_view/PROOF_RESULT.txt"), "utf8");
    expect(r).toMatch(/SUMMARY\s+PASS \d+\s+FAIL 0/);
    expect((r.match(/^PASS  \S.*every value identical: true \/ true/gm) || []).length).toBe(10);
    expect(r).not.toMatch(/^FAIL/m);
  });
});
