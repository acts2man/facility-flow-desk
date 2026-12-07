// Pins the safety properties of 20261204011000_overseer_schedule_read.sql to its text, and keeps the client's column list,
// route list and care-home tab in step with it. The live behaviour is proved by the rolled-back dry run in
// supabase/tests/overseer_schedule_read/ (PROOF_RESULT_timing.txt; the four-seat result is added after its rerun); the board itself by overseerScheduleView.dom.test.jsx.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { OVERSEER_ROUTE_ALLOW_LIST, overseerScheduleHref } from "@/lib/overseerAccess";

// schedulingData.js imports the browser client, so its two constants are read from its source text.
const dataSrc = fs.readFileSync("src/lib/schedulingData.js", "utf8");
const OVERSEER_SCHEDULE_VIEW = dataSrc.match(/export const OVERSEER_SCHEDULE_VIEW = '([^']+)'/)[1];
const OVERSEER_SCHEDULE_COLUMNS = dataSrc.match(/export const OVERSEER_SCHEDULE_COLUMNS = '([^']+)'/)[1];
const MIG = "supabase/migrations/20261204011000_overseer_schedule_read.sql";
const sql = fs.readFileSync(MIG, "utf8");
const code = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n").toLowerCase();
const VIEW_COLS = ["id", "facility_id", "service_date", "slot", "staff_id", "shift_start", "shift_end",
  "break_1_start", "break_1_end", "break_2_start", "break_2_end", "break_3_start", "break_3_end", "status"];
const LEFT_OUT = ["source_name", "note", "lead_note", "absence_reason", "exception_reason", "exception_type", "breaks_manual",
  "unavailability_override", "created_by", "created_at", "updated_at", "confirmed_", "acknowledged_", "ack_", "locked",
  "missed_", "expected_arrival", "source_home_number", "match_confidence", "is_trainee", "split_group_id", "is_pay_home"];

describe("migration 20261204011000", () => {
  it("is stamped after #1392 (20261203172000) and #1362 (20261204010000)", () => {
    expect("20261204011000" > "20261203172000").toBe(true);
    expect("20261204011000" > "20261204010000").toBe(true);
  });
  it("adds overseer_schedule_homes(): her homes asked once per query, an empty array for everyone else, same grants", () => {
    expect(code).toMatch(/create or replace function public\.overseer_schedule_homes\(\)\s+returns uuid\[\][\s\S]*?security definer[\s\S]*?set search_path to 'public'/);
    expect(code).toContain("select case when public.overseer__is_overseer()");
    expect(code).toContain("then coalesce(array(select public.overseer__my_homes()), '{}'::uuid[])");
    expect(code).toContain("else '{}'::uuid[] end");
    expect(code).toContain("revoke all on function public.overseer_schedule_homes() from public, anon;");
    expect(code).toContain("grant execute on function public.overseer_schedule_homes() to authenticated, service_role;");
  });
  it("adds one SECURITY DEFINER function that signed-in users may run and PUBLIC / anon may not", () => {
    expect(code).toMatch(/create or replace function public\.overseer_can_read_schedule\(p_facility uuid default null\)[\s\S]*?security definer[\s\S]*?set search_path to 'public'/);
    expect(code).toContain("revoke all on function public.overseer_can_read_schedule(uuid) from public, anon;");
    expect(code).toContain("grant execute on function public.overseer_can_read_schedule(uuid) to authenticated, service_role;");
  });
  it("does not loosen any existing overseer helper (no grant, no replace)", () => {
    for (const f of ["overseer__is_overseer", "overseer__home_ok", "overseer__my_homes", "overseer__role", "overseer_lock_applies"]) {
      expect(code).not.toMatch(new RegExp(`grant[^;]*${f}`));
      expect(code).not.toMatch(new RegExp(`create or replace function public\\.${f}\\b`));
    }
  });
  it("the view holds exactly the agreed columns, none of the left-out ones, and only her homes' rows", () => {
    const body = code.match(/create or replace view public\.schedule_assignment_overseer[\s\S]*?as\s+select([\s\S]*?)from public\.schedule_assignment sa\s+where sa\.facility_id = any \(\(select public\.overseer_schedule_homes\(\)\)::uuid\[\]\);/);
    expect(body).toBeTruthy();
    const cols = body[1].split(",").map((c) => c.trim().replace(/^sa\./, ""));
    expect(cols).toEqual(VIEW_COLS);
    for (const bad of LEFT_OUT) expect(cols.some((c) => c.startsWith(bad)), bad).toBe(false);
  });
  it("the view's gate is ONE sub-select (an InitPlan), never a function call per row", () => {
    const where = code.match(/from public\.schedule_assignment sa\s+where([\s\S]*?);/)[1];
    expect(where).toContain("(select public.overseer_schedule_homes())");
    expect(where).not.toMatch(/overseer_can_read_schedule|overseer__/);
    expect(where).not.toMatch(/sa\.facility_id\)/);
  });
  it("the view is a security_barrier view, not security_invoker, and authenticated gets SELECT only", () => {
    expect(code).toMatch(/create or replace view public\.schedule_assignment_overseer\s+with \(security_barrier = true\)/);
    expect(code).not.toContain("security_invoker");
    expect(code).toContain("revoke all on public.schedule_assignment_overseer from public, anon, authenticated;");
    expect(code).toContain("grant select on public.schedule_assignment_overseer to authenticated;");
    expect(code).not.toMatch(/grant (insert|update|delete|all)[^;]*schedule_assignment_overseer to (authenticated|anon|public)/);
  });
  it("adds no policy, grant or write path on schedule_assignment itself, and the two date policies are SELECT-only", () => {
    expect(code).not.toMatch(/on public\.schedule_assignment\s/);
    expect(code).not.toMatch(/create policy[^;]*overseer__(is_overseer|home_ok)/);
    const policies = code.match(/create policy[\s\S]*?;/g) || [];
    expect(policies.length).toBe(2);
    for (const p of policies) {
      expect(p).toMatch(/for select to authenticated/);
      expect(p).toMatch(/using \(\(select public\.overseer_can_read_schedule\(\)\)\)/);
    }
    expect(policies.join(" ")).toMatch(/on public\.pay_cycle_setting/);
    expect(policies.join(" ")).toMatch(/on public\.pay_period/);
  });
  it("its rollback removes exactly what it created", () => {
    const rb = fs.readFileSync("supabase/rollbacks/20261204011000_rollback_overseer_schedule_read.sql", "utf8");
    for (const s of ["drop policy if exists pay_period_select_overseer on public.pay_period;",
      "drop policy if exists pay_cycle_setting_select_overseer on public.pay_cycle_setting;",
      "drop view if exists public.schedule_assignment_overseer;",
      "drop function if exists public.overseer_can_read_schedule(uuid);",
      "drop function if exists public.overseer_schedule_homes();"]) expect(rb).toContain(s);
  });
});

describe("client", () => {
  it("reads the view by name with exactly the view's columns", () => {
    expect(OVERSEER_SCHEDULE_VIEW).toBe("schedule_assignment_overseer");
    expect(OVERSEER_SCHEDULE_COLUMNS.split(",")).toEqual(VIEW_COLS);
  });
  it("/scheduling is on her route list; the second board (/scheduling/board) is not", () => {
    expect(OVERSEER_ROUTE_ALLOW_LIST).toContain("/scheduling");
    expect(OVERSEER_ROUTE_ALLOW_LIST).not.toContain("/scheduling/board");
  });
  it("her care-home Schedule tab links into the existing board for that home; other roles keep ScheduleTab", () => {
    expect(overseerScheduleHref("f-1")).toBe("/scheduling?home=f-1");
    const page = fs.readFileSync("src/pages/CareHomeDetail.jsx", "utf8");
    expect(page).toMatch(/currentTab === "schedule"\s+&& \(isOverseerRole\(functionalRole\)\s+\/\/[^\n]*\n\s+\? <OverseerScheduleLink facilityId=\{resolvedFacilityId\} \/>\s+: <ScheduleTab careHome=\{resolved\} \/>\)/);
  });
  it("the view-only staff read is narrowed to ids and display columns, and the default read is unchanged", () => {
    expect(dataSrc).toContain("Array.isArray(opts?.staffIds)");
    expect(dataSrc).toContain("? 'id,first_name,last_name,aka_names,role,status'");
    const narrow = dataSrc.match(/const staffCols = staffIds\s+\? '([^']+)'/)[1];
    for (const bad of ["contact_phone", "contact_email", "email_bounce", "do_not_rehire", "pay_", "payment_method", "payout_"]) expect(narrow.includes(bad), bad).toBe(false);
    expect(dataSrc).toContain("readStaff().in('id', c)");
    const b = fs.readFileSync("src/pages/Scheduling.jsx", "utf8");
    expect(b).toContain("queryFn: () => getSchedulingBootstrap(readOnly ? { staffIds: overseerStaffIds } : undefined),");
    expect(b).toContain("enabled: !readOnly || !!assignmentsQ.data,");
    expect(b).toContain("emailsKnown: !readOnly,");
  });
  it("the proof's narrowed-staff column list is the board's (so the proof measures what the board reads)", () => {
    const proof = fs.readFileSync("supabase/tests/overseer_schedule_read/01_proof.sql.in", "utf8");
    const sqlCols = proof.match(/narrow_sql constant text := 'select ([^']+) from public\.staff_directory where id = any\(\$1\)'/)[1];
    const jsCols = dataSrc.match(/const staffCols = staffIds\s+\? '([^']+)'/)[1];
    expect(sqlCols.replace(/\s/g, "")).toBe(jsCols);
  });
  it("the board reads the view only in readOnly mode, and readOnly turns on for the overseer seat only", () => {
    const b = fs.readFileSync("src/pages/Scheduling.jsx", "utf8");
    expect(b).toContain("const readOnly = readOnlyProp || isOverseerRole(functionalRole);");
    expect(b).toContain("queryFn: () => (readOnly ? getPeriodAssignmentsOverseer(rangeStart, rangeEnd) : getPeriodAssignments(rangeStart, rangeEnd)),");
  });
});
