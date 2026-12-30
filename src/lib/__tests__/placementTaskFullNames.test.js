import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Pins the migration that puts the person's FULL name in placement / lead-pipeline task titles.
const sql = readFileSync(
  join(process.cwd(), "supabase/migrations/20261231235900_placement_tasks_full_name.sql"),
  "utf8",
);

describe("placement task titles show the full name", () => {
  const creators = [
    "lead_convert_tasks_open",
    "lead_flag_review_task_trigger",
    "lead_followup_set",
    "lead_sla_sync",
    "mc_lt_followup_sync",
    "mc_lt_score_reminder_sync",
    "mc_lt_anthem_task_trigger",
    "placement_approval_tasks_open",
    "placement_decision_notice_open",
    "recup_duty_sync",
  ];
  it("changes every creator that built an initials title", () => {
    for (const fn of creators) expect(sql).toContain(`'fn', '${fn}'`);
  });
  it("asserts each replacement matched, so a drifted body aborts", () => {
    expect(sql).toMatch(/expected text not found/);
  });
  it("collapses double spaces in names", () => {
    expect(sql).toContain("'\\s+', ' ', 'g'");
  });
  it("renames open tasks and the alerts that quote them", () => {
    expect(sql).toMatch(/update public\.task set title = v_new/);
    expect(sql).toMatch(/update public\.system_alert/);
  });
  it("touches no billing, payment or payout object", () => {
    expect(sql).not.toMatch(/accounting_invoice|accounting_payment|billing_profile|contractor_payment|check_register/);
  });
});
