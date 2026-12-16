import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

vi.mock("@/lib/supabaseClient", () => ({ supabase: { rpc: vi.fn() } }));

import { reportClockState, incidentSavePayload, SERVER_OWNED_INCIDENT_FIELDS, DUE_SOON_HOURS } from "@/lib/securityIncidentClock";
import { normalizeAccessReport, summarizeAccessReport, accessReportCsv } from "@/lib/securityAccessReport";

const ROOT = path.resolve(__dirname, "../../..");
const MIG = fs.readFileSync(
  path.join(ROOT, "supabase/migrations/20261216004000_security_records_and_logging.sql"), "utf8");
const ENTITIES = fs.readFileSync(path.join(ROOT, "src/api/supabaseEntities.js"), "utf8");

describe("incident report clock (screen)", () => {
  const now = new Date("2026-12-16T12:00:00Z");
  const base = { external_report_required: true, status: "open" };
  it("not required -> no clock", () => {
    expect(reportClockState({ status: "open" }, now).state).toBe("not_required");
  });
  it("reported wins over everything", () => {
    expect(reportClockState({ ...base, external_reported_at: "2026-12-16T01:00:00Z",
      external_report_due_at: "2026-12-15T00:00:00Z" }, now).state).toBe("reported");
  });
  it("overdue, due soon, on time", () => {
    expect(reportClockState({ ...base, external_report_due_at: "2026-12-16T11:59:00Z" }, now).state).toBe("overdue");
    expect(reportClockState({ ...base, external_report_due_at: "2026-12-16T17:00:00Z" }, now).state).toBe("due_soon");
    expect(reportClockState({ ...base, external_report_due_at: "2026-12-16T19:00:00Z" }, now).state).toBe("on_time");
  });
  it("a closed incident that was never reported says so", () => {
    expect(reportClockState({ ...base, status: "closed", external_report_due_at: "2026-12-16T11:00:00Z" }, now).state)
      .toBe("closed");
  });
  it("uses the same 6 hours as the database sweep", () => {
    expect(DUE_SOON_HOURS).toBe(6);
    expect(MIG).toMatch(/external_report_due_at - interval '6 hours'/);
  });
});

describe("incident save payload", () => {
  it("never sends a server-owned column", () => {
    const form = Object.fromEntries(SERVER_OWNED_INCIDENT_FIELDS.map((k) => [k, "x"]));
    const out = incidentSavePayload({ ...form, title: "t", external_report_window_hours: "12" });
    for (const k of SERVER_OWNED_INCIDENT_FIELDS) expect(out).not.toHaveProperty(k);
    expect(out.external_report_window_hours).toBe(12);
  });
  it("empty optional dates become null so clearing them clears them", () => {
    const out = incidentSavePayload({ date_resolved: "", external_reported_at: "" });
    expect(out.date_resolved).toBeNull();
    expect(out.external_reported_at).toBeNull();
    expect(out.external_report_window_hours).toBe(24);
  });
});

describe("access report", () => {
  const data = {
    generated_at: "x",
    logins: [
      { user_id: "1", email: "a@x.test", is_active: true, elevated: true, two_step_enrolled: true },
      { user_id: "2", email: "b@x.test", is_active: true, elevated: false, two_step_enrolled: false },
      { user_id: "3", email: "c@x.test", is_active: false, banned_until: null },
      { user_id: "4", email: "d@x.test", is_active: false, banned_until: "2999-01-01T00:00:00Z" },
    ],
    database_roles: [{ role: "service_role", superuser: false, bypasses_row_security: true, can_login: false }],
  };
  it("summarizes", () => {
    expect(summarizeAccessReport(normalizeAccessReport(data)))
      .toEqual({ active: 2, elevated: 1, activeWithoutTwoStep: 1, inactiveNotBanned: 1 });
  });
  it("tolerates an empty answer", () => {
    expect(normalizeAccessReport(null)).toEqual({ generatedAt: null, logins: [], databaseRoles: [] });
  });
  it("CSV has one line per login and the database roles", () => {
    const csv = accessReportCsv(normalizeAccessReport(data));
    expect(csv.split("\n").filter((l) => l.includes("@x.test"))).toHaveLength(4);
    expect(csv).toContain("service_role,false,true,false");
  });
});

describe("migration safety properties", () => {
  const tables = ["security_incident", "access_review", "business_associate_agreement", "risk_assessment"];
  it("the four tables are registered for the pages", () => {
    for (const t of tables) expect(ENTITIES).toContain(`"${t}",`);
  });
  it("locked to the security seats, no delete, nothing for anon", () => {
    for (const t of tables) {
      expect(MIG).toMatch(new RegExp(`alter table public\\.${t} enable row level security`));
      expect(MIG).toMatch(new RegExp(`revoke all on table public\\.${t} from anon`));
    }
    expect(MIG).toMatch(/revoke truncate, references, trigger, delete on table public\.%I from authenticated/);
    expect(MIG).not.toMatch(/for delete to authenticated using \(\(select public\.can_read_security_logs/);
    expect(MIG).not.toMatch(/authenticated_all/);
  });
  it("sends nothing outside the CRM", () => {
    expect(MIG).not.toMatch(/net\.http_post|resend|mailto|csirt/i);
  });
  it("never copies a PIN hash into the log", () => {
    const fn = MIG.slice(MIG.indexOf("function public.audit_account_security_event"),
      MIG.indexOf("create trigger trg_user_profile_security_audit"));
    expect(fn).not.toMatch(/ssn_pin_hash|ssn_pin_attempts/);
    expect(fn).toMatch(/to_jsonb\(old\)/);
    // Only the listed access columns are read out of the row.
    expect(fn).toMatch(/from unnest\(v_cols\)/);
  });
  it("every new definer function revokes anon", () => {
    const names = [...MIG.matchAll(/create or replace function public\.([a-z_]+)\(/g)].map((m) => m[1]);
    for (const n of names) expect(MIG).toMatch(new RegExp(`revoke all on function public\\.${n}\\([^)]*\\) from public, anon`));
  });
  it("activity_log becomes append-only without dropping its policy", () => {
    expect(MIG).toMatch(/activity_log_no_update on public\.activity_log as restrictive for update/);
    expect(MIG).toMatch(/activity_log_no_delete on public\.activity_log as restrictive for delete/);
    expect(MIG).not.toMatch(/\bdrop\b/i);
  });
});
