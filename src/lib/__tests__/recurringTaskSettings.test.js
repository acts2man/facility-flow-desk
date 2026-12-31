import { describe, it, expect } from "vitest";
import { canAccess, canManageRecurringTasks, RECURRING_TASKS_PATH } from "@/lib/permissions";
import { cadenceLabel } from "@/lib/recurringTaskSettings";

describe("recurring task settings", () => {
  it("is for executive_director and app_manager only", () => {
    for (const r of ["executive_director", "app_manager"]) expect(canManageRecurringTasks(r)).toBe(true);
    for (const r of ["accounting_manager", "office_manager", "compliance_manager", "home_director", "caregiver", null]) {
      expect(canManageRecurringTasks(r)).toBe(false);
    }
  });
  it("route follows the same rule", () => {
    expect(canAccess("executive_director", "user", RECURRING_TASKS_PATH, [])).toBe(true);
    expect(canAccess("office_manager", "admin", RECURRING_TASKS_PATH, [])).toBe(false);
  });
  it("describes cadences", () => {
    expect(cadenceLabel({ cadence: "weekly", weekday: 1 })).toBe("Every Monday");
    expect(cadenceLabel({ cadence: "every_other_week", weekday: 2, anchor_date: "2027-01-05" })).toBe("Every other Tuesday, starting 2027-01-05");
  });
});
