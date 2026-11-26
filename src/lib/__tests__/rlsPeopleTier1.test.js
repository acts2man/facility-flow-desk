// People lane PR 1: Tier 0 (revoke TRUNCATE/REFERENCES/TRIGGER) + Tier 1 (19 tables closed to named seats).
// Pins the migration's safety properties, that the proof/rollback list the same tables, and that the SQL seat lists match the app.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { canAccessSecurity } from "@/lib/permissions";

const ROOT = path.resolve(__dirname, "../../..");
const migFile = fs.readdirSync(path.join(ROOT, "supabase/migrations")).find((f) => f.endsWith("_rls_people_tier0_tier1.sql"));
const MIG = fs.readFileSync(path.join(ROOT, "supabase/migrations", migFile), "utf8");
const STMTS = MIG.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const PROOF = fs.readFileSync(path.join(ROOT, "supabase/tests/rls_people_tier1/01_rollback_test.sql"), "utf8");
const RB = fs.readFileSync(
  path.join(ROOT, "supabase/rollbacks", migFile.replace("_rls_people_tier0_tier1", "_rollback_rls_people_tier0_tier1")), "utf8");

const arrayAfter = (text, re) => [...text.match(re)[1].matchAll(/'([a-z0-9_]+)'/g)].map((m) => m[1]);
const TIER0 = arrayAfter(STMTS, /tables text\[\] := array\[(.*?)\];/s);
const TIER1 = [
  "resend_inbound_webhook_log", "ai_query_log", "ssn_access_log", "lic602_alert", "lic603_alert", "lic625_alert",
  "insurance_alert", "security_alert", "impersonation_log", "assessment_schedule", "rcfe_assessment",
  "mental_health_assessment", "dementia_assessment", "heavy_care_assessment", "placement_decision", "wrap_packet",
  "pre_assessment", "in_person_assessment", "medical_assessment",
];

describe("people lane PR 1 (Tier 0 + Tier 1)", () => {
  it("is stamped after every open PR and the live ledger seen on 2026-11-26 (20261126021500)", () => {
    expect(migFile.slice(0, 14) > "20261126021500").toBe(true);
  });

  it("Tier 0 revokes only the three dangerous privileges from authenticated, on 121 tables, with no duplicates", () => {
    expect(TIER0.length).toBe(121);
    expect(new Set(TIER0).size).toBe(121);
    expect(STMTS).toMatch(/revoke truncate, references, trigger on table public\.%I from authenticated/);
    expect(STMTS).toMatch(/revoke maintain on table public\.%I from authenticated/);
    // it never takes away SELECT / INSERT / UPDATE / DELETE from the 121
    expect(STMTS).not.toMatch(/revoke (all|select|insert|update|delete)[^;]*on table public\.%I from authenticated/);
  });

  it("Tier 1 tables are all in the Tier 0 list and every one drops the open policy", () => {
    for (const t of TIER1) expect(TIER0).toContain(t);
    expect((STMTS.match(/drop policy if exists/g) ?? []).length).toBeGreaterThanOrEqual(10); // 9 explicit + the loop over the 10 assessment tables
    expect(STMTS).not.toMatch(/using \(true\)|with check \(true\)/);
    expect(STMTS).not.toMatch(/to anon|to public/);
  });

  it("every Tier 1 table loses anon/PUBLIC and DELETE; none gets a delete policy", () => {
    for (const t of TIER1) {
      const loose = new RegExp(`revoke all on (public\\.)?${t} from public, anon`);
      const viaLoop = ["assessment_schedule", "rcfe_assessment", "mental_health_assessment", "dementia_assessment",
        "heavy_care_assessment", "placement_decision", "wrap_packet", "pre_assessment", "in_person_assessment", "medical_assessment"];
      expect(loose.test(STMTS) || viaLoop.includes(t)).toBe(true);
    }
    expect(STMTS).not.toMatch(/for delete/);
    expect(STMTS).toMatch(/revoke all on public\.%I from public, anon/);
    expect(STMTS).toMatch(/revoke delete on public\.%I from authenticated/);
  });

  it("the three tables written only by edge functions / definer functions get no client write grant", () => {
    for (const t of ["resend_inbound_webhook_log", "ai_query_log", "ssn_access_log"]) {
      expect(STMTS).toMatch(new RegExp(`revoke insert, update, delete on public\\.${t} from authenticated`));
      expect(STMTS).not.toMatch(new RegExp(`create policy \\w+ on public\\.${t} for (insert|update|delete)`));
    }
  });

  it("impersonation_log keeps the SECURITY INVOKER functions working but only on the caller's own row", () => {
    expect(STMTS).toMatch(/impersonation_log_insert[\s\S]*actor_user_id = \(select auth\.uid\(\)\) and \(select public\._can_impersonate\(\)\)/);
    expect(STMTS).toMatch(/impersonation_log_update[\s\S]*using \(actor_user_id = \(select auth\.uid\(\)\)/);
    // INSERT ... RETURNING needs the actor to read their own new row
    expect(STMTS).toMatch(/impersonation_log_select[\s\S]*or actor_user_id = \(select auth\.uid\(\)\)/);
  });

  it("every new SECURITY DEFINER function revokes PUBLIC and anon", () => {
    for (const fn of ["can_read_people_admin_data", "can_read_security_logs", "can_read_placement_assessment_documents"]) {
      expect(STMTS).toMatch(new RegExp(`revoke all on function public\\.${fn}\\(\\)\\s+from public, anon`));
    }
  });

  it("the security seat list matches canAccessSecurity in permissions.js", () => {
    const sql = arrayAfter(STMTS.slice(STMTS.indexOf("function public.can_read_security_logs")), /array\[(.*?)\]/s).sort();
    const app = ["it_department", "app_manager", "executive_director", "office_manager", "compliance_manager", "home_director",
      "accounting_manager", "placement_agent", "resident_services_coordinator", "caregiver", "home_admin"]
      .filter((r) => canAccessSecurity(r)).sort();
    expect(sql).toEqual(app);
  });

  it("the full-access seat list is the four roles canAccess() lets into every page", () => {
    const sql = arrayAfter(STMTS.slice(STMTS.indexOf("function public.can_read_people_admin_data")), /array\[(.*?)\]/s).sort();
    expect(sql).toEqual(["app_manager", "compliance_manager", "executive_director", "office_manager"]);
  });

  it("the three assessment tables the /documents generators read stay readable to accounting_manager and the Documents tab", () => {
    expect(STMTS).toMatch(/array\['accounting_manager'\], array\['Documents'\]/);
    expect(STMTS).toMatch(/docs_readable text\[\] := array\['pre_assessment','in_person_assessment','medical_assessment'\]/);
  });

  it("the proof and the rollback cover exactly the same 121 / 19 tables", () => {
    expect(arrayAfter(PROOF, /tier0 text\[\] := array\[(.*?)\];/s)).toEqual(TIER0);
    expect(arrayAfter(RB, /t0 text\[\] := array\[(.*?)\];/s)).toEqual(TIER0);
    expect(arrayAfter(RB, /t1 text\[\] := array\[(.*?)\];/s).sort()).toEqual([...TIER1].sort());
    for (const t of TIER1) expect(PROOF).toContain(`'${t}'`);
  });

  it("the proof always ends in an exception and tests simulated care-home seats", () => {
    expect(PROOF).toMatch(/raise exception 'PEOPLE-TIER1 PROOF/);
    for (const seat of ["caregiver", "home_admin", "home_director", "it_department"]) expect(PROOF).toContain(`'${seat}'`);
    expect(PROOF).toMatch(/role anon|set_config\('role','anon'/);
  });

  it("revokes every table privilege from anon on all 121 tables, and the rollback restores them as measured", () => {
    expect(STMTS).toMatch(/revoke all on table public\.%I from anon/);
    expect(PROOF).toMatch(/anon holds NO table privilege of any kind on any of the 121/);
    expect(RB).toMatch(/do \$anon\$/);
    for (const t of ["backfill_plan", "facility_document", "holidays", "invoice_pending_payment", "llc_sender", "pay_portal_client_error", "pni_payment", "title22_condition", "transport_driver"]) expect(RB).toContain(`'${t}'`);
    expect(RB).toMatch(/app_config to anon/);
    expect(RB).toMatch(/staff_loan_event to anon/);
  });

  it("the rollback restores MAINTAIN on PostgreSQL 17+ and says what it does not restore", () => {
    expect(RB).toMatch(/server_version_num'\)::int >= 170000/);
    expect((RB.match(/grant maintain/g) ?? []).length).toBeGreaterThanOrEqual(3);
    expect(MIG).toMatch(/188 public tables/);
    expect(MIG).not.toMatch(/MAINTAIN does not exist/);
  });

  it("the rollback is not in the migrations folder and reopens only what this PR closed", () => {
    expect(fs.existsSync(path.join(ROOT, "supabase/migrations", migFile.replace("_rls_people_tier0_tier1", "_rollback_rls_people_tier0_tier1")))).toBe(false);
    expect(RB).not.toMatch(/drop table|truncate table/i);
  });
});
