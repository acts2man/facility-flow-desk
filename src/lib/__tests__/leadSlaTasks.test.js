// The SQL timer (lead_sla_hours in 20261229011000_lead_sla_tasks.sql) must match the board's slaHours.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { MAIN_STAGES } from "../assessmentPipeline.js";

const sql = fs.readFileSync(path.resolve(__dirname, "../../../supabase/migrations/20261229011000_lead_sla_tasks.sql"), "utf8");
const body = sql.slice(sql.indexOf("function public.lead_sla_hours"), sql.indexOf("function public.lead_sla_stage_label"));

describe("lead_sla_hours matches MAIN_STAGES", () => {
  it("every stage with a timer has the same hours, and no other stage has one", () => {
    const fromSql = Object.fromEntries([...body.matchAll(/when '([a-z_]+)' then (\d+)/g)].map((m) => [m[1], Number(m[2])]));
    const fromJs = Object.fromEntries(MAIN_STAGES.filter((s) => s.slaHours && !s.terminal).map((s) => [s.key, s.slaHours]));
    expect(fromSql).toEqual(fromJs);
  });
  it("hands tasks to primary placement agents until 2027-01-01, then the lead's agent", () => {
    expect(sql).toContain("v_today >= date '2027-01-01'");
    expect(sql).toContain("public.normalize_role(fa.assigned_role) = 'placement_agent'");
  });
});
