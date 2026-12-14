// Administrator Overseer: no read and no write on public.timecard. Migration 20261204016000_overseer_timecard_lock.sql.
// Owner decision 2026-12-04: anyone holding a home_overseer role row gets NO read and NO write on timecard; everyone else is unchanged
// (closing the table to the other roles is a later, separate project). These tests pin the migration TEXT and the premise that no screen
// an overseer can open reads time cards. The behaviour itself is proven by supabase/tests/overseer_timecard_lock (local cluster) and by the
// rolled-back live batch (PROOF_RESULT.txt) that compares every other seat before and after.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { OVERSEER_ROUTE_ALLOW_LIST, OVERSEER_ALWAYS_OPEN_PATHS, OVERSEER_HIDDEN_TAB_IDS, OVERSEER_EXISTING_TAB_IDS } from "@/lib/overseerAccess";

const ROOT = path.resolve(__dirname, "../../..");
const MIGS = path.join(ROOT, "supabase/migrations");
const file = fs.readdirSync(MIGS).find((f) => f.endsWith("_overseer_timecard_lock.sql"));
const SQL = fs.readFileSync(path.join(MIGS, file), "utf8");
const CODE = SQL.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

describe("migration shape", () => {
  it("is stamped after the live ledger max read 2026-12-04 (20261203172000) and after the open overseer files 20261204011000 / 20261204014000", () => {
    const v = Number(file.slice(0, 14));
    expect(v).toBeGreaterThanOrEqual(20261204016000);
  });
  it("adds exactly ONE policy and changes nothing else", () => {
    const creates = [...CODE.matchAll(/create (?:or replace )?(function|view|table|policy|trigger|index|type)\s+([a-z_]+)/gi)].map((m) => `${m[1].toLowerCase()} ${m[2]}`);
    expect(creates).toEqual(["policy timecard_overseer_lock"]);
    expect(CODE).not.toMatch(/\balter\b|\bgrant\b|\brevoke\b|\btruncate\b|\binsert\b|\bupdate\b|\bdelete\b|\bcreate function\b|\bcreate view\b|\bcreate table\b/i);
    const drops = [...CODE.matchAll(/\bdrop\s+([a-z]+)\s+(?:if exists\s+)?([a-z_]+)/gi)].map((m) => `${m[1].toLowerCase()} ${m[2]}`);
    expect(drops).toEqual(["policy timecard_overseer_lock"]);
  });
  it("is the SAME restrictive pattern as the existing overseer locks (accounting_payment / invoice_line_item), on timecard", () => {
    const money = fs.readFileSync(path.join(MIGS, fs.readdirSync(MIGS).find((f) => f.endsWith("_overseer_money_lock.sql"))), "utf8");
    const shape = (t, table, name) => {
      const m = t.match(new RegExp(`create policy ${name} on public\\.${table} (as restrictive for all to authenticated)\\s+using \\((not \\(select public\\.overseer_lock_applies\\(\\)\\))\\)\\s+with check \\((not \\(select public\\.overseer_lock_applies\\(\\)\\))\\);`));
      return m && m.slice(1).join(" | ");
    };
    const existing = shape(money, "accounting_payment", "accounting_payment_overseer_lock");
    expect(existing).toBeTruthy();
    expect(shape(CODE, "timecard", "timecard_overseer_lock")).toBe(existing);
  });
  it("uses the existing fail-closed lock function and creates no helper of its own", () => {
    expect(CODE).toContain("public.overseer_lock_applies()");
    expect(CODE).not.toMatch(/overseer_schedule_homes|overseer__my_homes|overseer__is_overseer/);
  });
  it("names no role: it is written TRUE for everybody who is not an overseer, so no other role can be affected by the text", () => {
    expect(CODE).not.toMatch(/executive|app_manager|office_manager|home_director|home_admin|compliance|accounting|resident_services|placement|caregiver|service_role|anon/i);
  });
  it("the header states the decision, that nothing is closed for other roles, and that no screen changes", () => {
    expect(SQL).toMatch(/NO read and NO write/);
    expect(SQL).toMatch(/later, separate project/);
    expect(SQL).toMatch(/SCREEN EFFECT: none/);
  });
});

describe("rollback and proof files are committed", () => {
  const stamp = file.slice(0, 14);
  it("the rollback sits OUTSIDE supabase/migrations and drops only that policy", () => {
    expect(fs.existsSync(path.join(MIGS, `${stamp}_rollback_overseer_timecard_lock.sql`))).toBe(false);
    const rb = read(`supabase/rollbacks/${stamp}_rollback_overseer_timecard_lock.sql`);
    const code = rb.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    expect([...code.matchAll(/\bdrop\s+([a-z]+)\s+(?:if exists\s+)?([a-z_]+)/gi)].map((m) => `${m[1].toLowerCase()} ${m[2]}`)).toEqual(["policy timecard_overseer_lock"]);
    expect(code).not.toMatch(/\bcreate\b|\balter\b|\bgrant\b/i);
  });
  it("the throwaway-cluster proof, the live proof template, its assembler and its outgoing-text check exist", () => {
    for (const f of ["00_fixture.sql", "10_measure.sql", "20_compare.sql", "30_schema_snap.sql", "01_proof.sql.in", "assemble_proof.sh", "check_outgoing.sh", "90_live_proof_stubs.sql"]) {
      expect(fs.existsSync(path.join(ROOT, "supabase/tests/overseer_timecard_lock", f)), f).toBe(true);
    }
    expect(fs.existsSync(path.join(ROOT, "scripts/verify-overseer-timecard-lock-sql.sh"))).toBe(true);
  });
  it("the live proof template covers every seat the owner named, the five overseers and the ten caller-run functions, and always ends in RAISE EXCEPTION", () => {
    const t = read("supabase/tests/overseer_timecard_lock/01_proof.sql.in");
    for (const s of ["app_manager", "executive_director", "office_manager", "compliance_manager", "home_director", "home_admin", "accounting_manager", "resident_services_coordinator", "placement_agent", "caregiver"]) expect(t).toContain(s);
    for (const u of ["fb7c36ca-93b7-4be0-b627-b5499df59b7f", "bfbe687a-fc4e-4089-a85c-ed788e33f0f2", "ee98cddc-9d87-403a-8aca-85ce4a9064f1", "afda7cd9-f4ac-4a54-9bdd-754637a61da6", "9951dc70-566d-4dca-af54-24f110540de3"]) expect(t).toContain(u);
    for (const f of ["get_timecard_overlaps", "get_missing_pay_rates", "get_payout_runs", "get_period_payout_preview", "pay_period_outstanding_shifts", "payout_run_mark_paid", "payout_unsettled_days", "record_paper_timecards", "recompute_staggered_breaks", "generate_disbursement_batch"]) expect(t).toContain(`public.${f}(`);
    expect(t).toMatch(/raise exception E'PROOF_REPORT/);
    expect(t).not.toMatch(/\bcommit\b/i);
    expect(t).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i); // no email address in the text that goes to live
  });
});

describe("premise: no screen an overseer can open reads time cards", () => {
  // The pages that read the timecard table (grep of src, 2026-12-04) and the route each one lives on.
  const TIMECARD_PAGES = {
    "/timesheets": "src/pages/Timesheets.jsx", "/timecard-approval": "src/pages/TimecardApproval.jsx", "/payout-preview": "src/pages/PayoutPreview.jsx",
    "/payout-runs": "src/pages/PayoutRuns.jsx", "/attendance-exceptions": "src/pages/AttendanceExceptions.jsx", "/staff/:id": "src/pages/StaffDetail.jsx",
    "/payout-statements": "src/pages/PayoutStatements.jsx", "/contractor-portal": "src/pages/ContractorPortal.jsx", "/scheduling": "src/pages/Scheduling.jsx",
  };
  const OPEN = [...OVERSEER_ROUTE_ALLOW_LIST, ...OVERSEER_ALWAYS_OPEN_PATHS];
  it("every timecard-reading page is off her route list, except the view-only scheduling board that skips the timecard read for her", () => {
    for (const [route, pageFile] of Object.entries(TIMECARD_PAGES)) {
      if (!OPEN.includes(route)) continue;
      expect(route, `${route} is on the overseer route list`).toBe("/scheduling");
      const page = read(pageFile);
      // #1395: the board's period-wide timecard read is switched off for the view-only seat.
      expect(page).toMatch(/const timecardsQ = useQuery\(\{[\s\S]{0,400}enabled: !readOnly/);
    }
  });
  it("the care-home Time Cards tab (which reads TimeClockEntry, not timecard) stays hidden from her", () => {
    expect(OVERSEER_HIDDEN_TAB_IDS).toContain("timecards");
    expect(OVERSEER_EXISTING_TAB_IDS).not.toContain("timecards");
  });
  it("no care-home tab she may open reads the timecard table", () => {
    for (const f of fs.readdirSync(path.join(ROOT, "src/components/carehome"))) {
      if (!/\.jsx?$/.test(f)) continue;
      const src = read(`src/components/carehome/${f}`);
      expect(src, f).not.toMatch(/entities\.Timecard\b|from\(['"]timecard['"]\)|filterAll\(["']Timecard["']|listAll\(["']Timecard["']/);
    }
  });
});
