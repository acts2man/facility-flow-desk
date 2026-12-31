// Pins the two discharge follow-ups requested by the owner on 2026-12-31:
//   1. the accounting "Verify final billing" task says "Must collect any past
//      due balance within 7 days", and nothing else in that function changed;
//   2. Resident Services and Placement get FYI notices on every discharge.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

const MIG = (f) => readFileSync(path.resolve(__dirname, "../../../supabase/migrations", f), "utf8");
const WORDING = MIG("20270103182500_discharge_task_collect_wording.sql");
const FYI = MIG("20270103182600_discharge_fyi_notices.sql");

function body(sql) {
  const a = sql.indexOf("as $fn$") + "as $fn$".length;
  return sql.slice(a, sql.indexOf("$fn$", a));
}

describe("discharge billing task wording", () => {
  it("is the live body plus the two collection lines and no resident_id on its alert", () => {
    const b = body(WORDING)
      .replace("       E'Must collect any past due balance within 7 days. '\n    || E'Each open invoice", "       E'Each open invoice")
      .replace("    || E'MUST COLLECT ANY PAST DUE BALANCE WITHIN 7 DAYS.\\n\\n'\n", "")
      .replace("      task_id, facility_id, promotable)", "      task_id, resident_id, facility_id, promotable)")
      .replace("      v_task, new.assigned_facility_id, false);", "      v_task, new.id, new.assigned_facility_id, false);");
    // md5(prosrc) of create_discharge_billing_review_task() on live, read 2026-12-31
    expect(createHash("md5").update(b).digest("hex")).toBe("e44dac00568cc3c225a1268b41e8520e");
  });
  it("keeps the due date at discharge date (or today) + 3", () => {
    expect(body(WORDING)).toContain("v_due := greatest(v_discharge_date, v_today) + 3;");
  });
});

describe("discharge FYI notices", () => {
  it("fires on the same status change as the billing review trigger", () => {
    expect(FYI).toMatch(/new\.status = any \(array\['discharged', 'deceased'\]\)/);
    expect(FYI).toMatch(/coalesce\(old\.status, ''\) <> all \(array\['discharged', 'deceased'\]\)/);
  });
  it("never puts resident_id on the alert (discharge_resident would auto-resolve it)", () => {
    const inserts = FYI.split("insert into public.system_alert (").slice(1).map((s) => s.split(")")[0]);
    expect(inserts).toHaveLength(2);
    for (const cols of inserts) expect(cols).not.toMatch(/\bresident_id\b/);
  });
  it("sends by role, primary holders first, backups only as a fallback", () => {
    expect(FYI).toContain("discharge_fyi_recipients('resident_services_coordinator')");
    expect(FYI).toContain("discharge_fyi_recipients('placement_agent')");
    expect(FYI).toMatch(/where not exists \(select 1 from primary_holders\)/);
  });
  it("is not a task and is not promotable", () => {
    expect(FYI).not.toMatch(/insert into public\.task\b/);
    expect(FYI).toMatch(/v_fac_id, false\n/);
  });
  it("uses the Vacancy Tracker's open-bed rule", () => {
    for (const piece of ["f.facility_type = 'main'", "b.status = 'vacant'", "rm.status = 'active'", "rm.room_type not in ('caregiver', 'office')"])
      expect(FYI).toContain(piece);
  });
  it("starts with a lock timeout because it adds a trigger on resident", () => {
    expect(FYI).toMatch(/^set local lock_timeout = '3s';$/m);
  });
});
