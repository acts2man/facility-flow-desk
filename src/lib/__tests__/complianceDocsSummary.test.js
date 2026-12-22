import { describe, it, expect } from "vitest";
import { formState, summarize, latestRecord } from "@/lib/complianceDocsSummary";

const T = "2026-12-17";
describe("complianceDocsSummary", () => {
  it("classifies dates", () => {
    expect(formState({ expiration_date: "2026-12-16" }, T).state).toBe("expired");
    expect(formState({ expiration_date: "2026-12-17" }, T).state).toBe("expiring");
    expect(formState({ expiration_date: "2027-01-16" }, T).state).toBe("expiring");
    expect(formState({ expiration_date: "2027-01-17" }, T).state).toBe("current");
    expect(formState(null, T).state).toBe("missing");
  });
  it("uses the newest record and lists expired residents first", () => {
    const res = [{ id: "a", first_name: "A", last_name: "Z" }, { id: "b", first_name: "B", last_name: "Y" }, { id: "c", first_name: "C", last_name: "X" }];
    const recs = {
      lic602: [
        { resident_id: "a", expiration_date: "2026-01-01", created_at: "2025-01-01" },
        { resident_id: "a", expiration_date: "2028-01-01", created_at: "2026-06-01" },
        { resident_id: "b", expiration_date: "2026-12-30", created_at: "2026-01-01" },
        { resident_id: "c", expiration_date: "2026-11-01", created_at: "2026-01-01" },
      ],
      lic603: [], lic625: [],
    };
    expect(latestRecord(recs.lic602.slice(0, 2)).expiration_date).toBe("2028-01-01");
    const s = summarize(res, recs, T);
    expect(s.flagged.map((r) => r.resident.id)).toEqual(["c", "b", "a"].filter((x) => x !== "a").concat([]));
    expect(s.counts.expired).toBe(1);
  });
});

describe("complianceDocsSummary with TB", () => {
  const res = [{ id: "a", first_name: "A", last_name: "Z" }, { id: "b", first_name: "B", last_name: "Y" }, { id: "c", first_name: "C", last_name: "X" }];
  it("flags an expired or expiring TB test, newest test date wins, and does not count missing TB", () => {
    const s = summarize(res, {
      lic602: [], lic603: [], lic625: [],
      tb: [
        { resident_id: "a", test_date: "2025-01-01", expiration_date: "2026-01-01", created_at: "2025-01-01" },
        { resident_id: "a", test_date: "2026-12-01", expiration_date: "2027-12-01", created_at: "2026-12-01" },
        { resident_id: "b", test_date: "2025-12-20", expiration_date: "2026-12-30", created_at: "2025-12-20" },
        { resident_id: "c", test_date: "2025-01-01", expiration_date: "2026-11-01", created_at: "2025-01-01" },
      ],
    }, T);
    expect(s.flagged.map((r) => r.resident.id)).toEqual(["c", "b"]);
    const tb = (id) => s.flagged.find((r) => r.resident.id === id).forms.find((f) => f.key === "tb");
    expect(tb("c").state).toBe("expired");
    expect(tb("b").state).toBe("expiring");
    // 3 residents x 3 LIC forms are missing; the 3 TB rows (a current, b, c) add nothing to "missing"
    expect(s.counts.missing).toBe(9);
    const none = summarize(res, { lic602: [], lic603: [], lic625: [], tb: [] }, T);
    expect(none.counts.missing).toBe(9);
    expect(none.flagged).toEqual([]);
  });
  it("migration text keeps the alert free of results and flags", () => {
    const fs = require("node:fs");
    const m = fs.readFileSync("supabase/migrations/20261223163000_tb_test_alert_routing.sql", "utf8");
    const body = m.split("create or replace function public.sync_tb_test_alerts")[1].split("revoke execute")[0];
    expect(body).not.toMatch(/t\.result|\bHIV\b|\bAIDS\b|'pass'|'fail'|\bpassed\b|\bfailed\b/i);
    expect(m).toMatch(/revoke execute on function public\.sync_tb_test_alerts\(\) from public, anon, authenticated/);
    expect(m).toMatch(/set search_path = public, pg_temp/);
    expect(m).toMatch(/appointment_task_overseer/);
    expect(m).toMatch(/'tb_test_escalated'/);
    expect(m).toMatch(/'compliance_manager'/);
  });
});

describe("LIC 602/603/625 alert routing migration", () => {
  const m = require("node:fs").readFileSync("supabase/migrations/20261223171500_lic_alert_overseer_routing.sql", "utf8");
  it("routes to the overseer, falls back to RSC, escalates to Team Leads with caps", () => {
    expect(m).toMatch(/appointment_task_overseer\(public\.appointment_task_home/);
    expect(m).toMatch(/resident_services_coordinator/);
    expect(m).toMatch(/'compliance_manager'/);
    expect(m).toMatch(/c_overseer_cap constant int := 10/);
    expect(m).toMatch(/c_daily_cap constant int := 20/);
    expect(m).toMatch(/revoke execute on function public\.sync_lic_alert_routing\(\) from public, anon, authenticated/);
    expect(m).toMatch(/j := public\.sync_tb_test_alerts\(\)/);
    expect(m).not.toMatch(/\bHIV\b/);
  });
});
