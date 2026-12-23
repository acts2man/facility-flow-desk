import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  addDays, isMonday, mondayOf, nextWeekMonday, weekEnd, weekForTaskDueDate, ordinal,
  birthdayDayLabel, weekRangeLabel, homeLabel, birthdayLine, groupByLlc, llcHeading,
  llcBlockText, NO_BIRTHDAYS_TEXT,
} from "@/lib/weeklyBirthdays";
import {
  canAccess, canViewBirthdayReport, BIRTHDAY_REPORT_ROLES, BIRTHDAY_REPORT_PATH,
} from "@/lib/permissions";
import { buildNavGroups } from "@/lib/navConfig";

const root = path.resolve(__dirname, "../../..");
const MIGRATION = "supabase/migrations/20261016132344_weekly_birthday_report.sql";
const sql = fs.readFileSync(path.join(root, MIGRATION), "utf8");
const sqlOnly = sql.replace(/--[^\n]*/g, "");

describe("which week the report shows", () => {
  it("Friday sends the FOLLOWING Monday–Sunday (owner's examples)", () => {
    expect(nextWeekMonday("2026-10-16")).toBe("2026-10-19");
    expect(weekEnd("2026-10-19")).toBe("2026-10-25");
    expect(nextWeekMonday("2026-10-23")).toBe("2026-10-26");
    expect(weekEnd("2026-10-26")).toBe("2026-11-01");
  });

  it("every day of a week points at the next week's Monday", () => {
    for (const d of ["2026-10-12", "2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16", "2026-10-17", "2026-10-18"]) {
      expect(nextWeekMonday(d), d).toBe("2026-10-19");
    }
    // The Monday the task is created points at the week the task is about.
    expect(nextWeekMonday("2026-10-19")).toBe("2026-10-26");
  });

  it("crosses the year end", () => {
    expect(nextWeekMonday("2026-12-25")).toBe("2026-12-28");
    expect(weekEnd("2026-12-28")).toBe("2027-01-03");
    expect(weekRangeLabel("2026-12-28")).toBe("December 28, 2026 – January 3, 2027");
    expect(nextWeekMonday("2027-01-01")).toBe("2027-01-04");
  });

  it("picker: any date snaps to its Monday; only Mondays are Mondays", () => {
    expect(mondayOf("2026-10-22")).toBe("2026-10-19");
    expect(mondayOf("2026-10-25")).toBe("2026-10-19");
    expect(mondayOf("2026-10-19")).toBe("2026-10-19");
    expect(isMonday("2026-10-19")).toBe(true);
    expect(isMonday("2026-10-20")).toBe(false);
    expect(mondayOf("not a date")).toBe(null);
    expect(mondayOf("2026-02-31")).toBe(null);
  });

  it("a birthday task due Friday links to the Monday after it", () => {
    expect(weekForTaskDueDate("2026-10-23")).toBe("2026-10-26");
    expect(weekForTaskDueDate("2027-01-01")).toBe("2027-01-04");
    expect(weekForTaskDueDate(null)).toBe(null);
  });

  it("addDays handles month and leap-year edges", () => {
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2027-02-28", 1)).toBe("2027-03-01");
    expect(addDays("2026-10-31", 1)).toBe("2026-11-01");
  });
});

describe("line format", () => {
  it("Month day with ordinal, never the year", () => {
    expect(birthdayDayLabel("2026-10-26")).toBe("October 26th");
    expect(birthdayDayLabel("2027-01-01")).toBe("January 1st");
    expect(birthdayDayLabel("2026-10-22")).toBe("October 22nd");
    expect(birthdayDayLabel("2026-10-23")).toBe("October 23rd");
    expect(birthdayDayLabel("2026-10-11")).toBe("October 11th");
    expect(birthdayDayLabel("2026-10-12")).toBe("October 12th");
    expect(birthdayDayLabel("2026-10-13")).toBe("October 13th");
    expect(birthdayDayLabel("2027-02-28")).toBe("February 28th");
    expect(ordinal(21)).toBe("21st");
    expect(ordinal(31)).toBe("31st");
  });

  it("Home #N - name - date - turning age", () => {
    const row = { home_number: "23", resident_name: "Lane Copperton", birthday: "2026-10-26", turning: 77 };
    expect(birthdayLine(row)).toBe("Home #23 - Lane Copperton - October 26th - turning 77");
  });

  it("a home is always named by its number", () => {
    expect(homeLabel({ home_number: "10" })).toBe("Home #10");
    expect(homeLabel({ home_number: " 7 " })).toBe("Home #7");
  });

  it("no room number, birth year or id leaks into a line", () => {
    const row = {
      home_number: "7", resident_name: "Gale Rookwood", birthday: "2026-11-01", turning: 72,
      room_number: "R9", date_of_birth: "1954-11-01", resident_id: "abc",
    };
    const line = birthdayLine(row);
    expect(line).toBe("Home #7 - Gale Rookwood - November 1st - turning 72");
    expect(line).not.toMatch(/1954|R9|abc/);
  });
});

describe("grouping by LLC", () => {
  const rows = [
    { llc_id: "LLC-0004", llc_name: "Diana Garcia (Sole Proprietor)", llc_dba_name: "Golden Legacy Senior Care", home_number: "21", resident_name: "Diane Bunton", birthday: "2026-10-30", turning: 75 },
    { llc_id: "LLC-0004", llc_name: "Diana Garcia (Sole Proprietor)", llc_dba_name: "Golden Legacy Senior Care", home_number: "4", resident_name: "Zed Late", birthday: "2026-11-01", turning: 80 },
    { llc_id: "LLC-0004", llc_name: "Diana Garcia (Sole Proprietor)", llc_dba_name: "Golden Legacy Senior Care", home_number: "21", resident_name: "Parker Fairholt", birthday: "2026-10-29", turning: 74 },
    { llc_id: "LLC-0001", llc_name: "Abounding Peace LLC", llc_dba_name: null, home_number: null, home_name: null, resident_name: null, birthday: null, turning: null },
    { llc_id: "LLC-0010", llc_name: "Sacramento Senior Living LLC", llc_dba_name: null, home_number: "7", resident_name: "Gale Rookwood", birthday: "2026-11-01", turning: 72 },
  ];

  it("one block per LLC, by LLC name; empty LLC keeps its block", () => {
    const blocks = groupByLlc(rows);
    expect(blocks.map((b) => b.llc_id)).toEqual(["LLC-0001", "LLC-0004", "LLC-0010"]);
    expect(blocks[0].rows).toEqual([]);
  });

  it("homes by number (4 before 21), then date", () => {
    const b = groupByLlc(rows).find((x) => x.llc_id === "LLC-0004");
    expect(b.rows.map(birthdayLine)).toEqual([
      "Home #4 - Zed Late - November 1st - turning 80",
      "Home #21 - Parker Fairholt - October 29th - turning 74",
      "Home #21 - Diane Bunton - October 30th - turning 75",
    ]);
  });

  it("heading shows the DBA when there is one", () => {
    const blocks = groupByLlc(rows);
    expect(llcHeading(blocks[1])).toBe("Diana Garcia (Sole Proprietor) (dba Golden Legacy Senior Care)");
    expect(llcHeading(blocks[0])).toBe("Abounding Peace LLC");
  });

  it("Copy text is plain text, one block at a time", () => {
    const blocks = groupByLlc(rows);
    expect(llcBlockText(blocks[1], "2026-10-26")).toBe([
      "Diana Garcia (Sole Proprietor) (dba Golden Legacy Senior Care)",
      "Birthdays October 26 – November 1, 2026",
      "",
      "Home #4 - Zed Late - November 1st - turning 80",
      "Home #21 - Parker Fairholt - October 29th - turning 74",
      "Home #21 - Diane Bunton - October 30th - turning 75",
    ].join("\n"));
    expect(llcBlockText(blocks[0], "2026-10-26")).toBe(
      `Abounding Peace LLC\nBirthdays October 26 – November 1, 2026\n\n${NO_BIRTHDAYS_TEXT}`,
    );
    expect(NO_BIRTHDAYS_TEXT).toBe("No birthdays this week.");
  });
});

describe("access", () => {
  it("client role list matches can_view_birthday_report() in the migration", () => {
    const fn = sqlOnly.match(/function public\.can_view_birthday_report\(\)[\s\S]*?array\[([\s\S]*?)\]/);
    expect(fn).not.toBeNull();
    const sqlRoles = [...fn[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
    expect(sqlRoles).toEqual([...BIRTHDAY_REPORT_ROLES].sort());
  });

  it("the allowed seats, by primary role", () => {
    for (const role of [
      "resident_services_coordinator", "accounting_manager", "office_manager",
      "executive_director", "app_manager", "compliance_manager", "home_director", "care_home_director",
    ]) {
      expect(canViewBirthdayReport(role), role).toBe(true);
      expect(canAccess(role, "user", BIRTHDAY_REPORT_PATH), role).toBe(true);
    }
  });

  it("everyone else is refused — tab grants, additional roles and platform admin do not widen it", () => {
    for (const role of ["placement_agent", "caregiver", "home_admin", "it_department", null, undefined]) {
      expect(canViewBirthdayReport(role), String(role)).toBe(false);
      expect(canAccess(role, "user", BIRTHDAY_REPORT_PATH), String(role)).toBe(false);
    }
    expect(canAccess("placement_agent", "user", BIRTHDAY_REPORT_PATH, [], ["Reports"])).toBe(false);
    expect(canAccess("placement_agent", "user", BIRTHDAY_REPORT_PATH, ["resident_services_coordinator"])).toBe(false);
    expect(canAccess(null, "admin", BIRTHDAY_REPORT_PATH)).toBe(false);
    expect(canAccess("caregiver", "user", "/Reports/Birthdays/")).toBe(false);
  });

  it("sidebar: allow-list and full-nav seats see it; refused seats never do", () => {
    const has = (role, tabs = []) =>
      buildNavGroups(role, "user", [], tabs).some((g) => g.items.some((i) => i.path === BIRTHDAY_REPORT_PATH));
    for (const role of ["home_director", "resident_services_coordinator", "accounting_manager",
      "executive_director", "office_manager", "app_manager"]) {
      expect(has(role), role).toBe(true);
    }
    expect(has("placement_agent", ["Reports"])).toBe(false);
    expect(has("caregiver", ["Reports"])).toBe(false);
  });

  it("Team Lead sidebar stays tab_access-only (default deny): shown only with a Reports grant", () => {
    const has = (tabs) =>
      buildNavGroups("compliance_manager", "user", [], tabs).some((g) => g.items.some((i) => i.path === BIRTHDAY_REPORT_PATH));
    expect(has(["Communications", "Documents", "Facilities:care-homes", "Residents", "Workforce"])).toBe(false);
    expect(has(["Reports"])).toBe(true);
    // The route itself is open to Team Lead either way (they reach it from their task).
    expect(canAccess("compliance_manager", "user", BIRTHDAY_REPORT_PATH, [], [])).toBe(true);
  });
});

describe("migration guard rails", () => {
  it("only the gated entry point is granted to signed-in users", () => {
    expect(sqlOnly).toMatch(/grant execute on function public\.get_weekly_birthdays\(date\) to authenticated/);
    expect(sqlOnly).toMatch(/revoke all on function public\.weekly_birthday_rows\(date\) from public, anon, authenticated/);
    expect(sqlOnly).toMatch(/revoke all on function public\.generate_birthday_report_tasks\(boolean, date\) from public, anon, authenticated/);
    expect(sqlOnly).not.toMatch(/grant execute on function public\.weekly_birthday_rows/);
  });

  it("regular homes only: home number required; bed lease and room-and-board homes and bed lease residents excluded", () => {
    expect(sqlOnly).toMatch(/r\.status = 'active'/);
    expect(sqlOnly).toMatch(/coalesce\(r\.is_soft_deleted, false\) = false/);
    expect(sqlOnly).toMatch(/r\.placement_type is distinct from 'bed_lease'/);
    expect(sqlOnly).toMatch(/coalesce\(f\.facility_type, 'main'\) not in \('bed_lease', 'room_and_board'\)/);
    expect(sqlOnly).toMatch(/nullif\(btrim\(f\.home_number\), ''\) is not null/);
    expect(sqlOnly).toMatch(/f\.status = 'active'/);
    // No home-name fallback is returned any more.
    expect(sqlOnly).not.toMatch(/home_name/);
  });

  it("the report never reads the denormalized placement copies", () => {
    expect(sqlOnly).not.toMatch(/assigned_facility_id/);
    expect(sqlOnly).not.toMatch(/r\.llc_id/);
  });

  it("task: Monday (Pacific), due Friday, following week, RSC + Team Lead, empty overseer slot", () => {
    expect(sqlOnly).toMatch(/\(now\(\) at time zone 'America\/Los_Angeles'\)::date/);
    expect(sqlOnly).toMatch(/extract\(isodow from v_today\) <> 1/);
    expect(sqlOnly).toMatch(/v_due\s+:= v_today \+ 4;/);
    expect(sqlOnly).toMatch(/v_week := v_today \+ 7;/);
    expect(sqlOnly).toMatch(/values \('birthday_report_task_roles', 'resident_services_coordinator,compliance_manager', now\(\)\)/);
    expect(sqlOnly).toMatch(/values \('birthday_report_extra_assignees', '', now\(\)\)/);
    expect(sqlOnly).toMatch(/'Send weekly birthday list to care homes'/);
    expect(sqlOnly).toMatch(/cron\.schedule\('birthday-report-tasks-daily'/);
  });

  it("each task self-reviews, so Mark done closes it (cash-envelope pattern)", () => {
    expect(sqlOnly).toMatch(/assigned_to, assigned_by, reviewer_id, status/);
    expect(sqlOnly).toMatch(/r\.id, v_by, r\.id, 'pending', 'birthday_report', v_key/);
  });

  it("one person done closes the other copies for the SAME week, naming who and when", () => {
    const fn = sqlOnly.match(/function public\.task_close_birthday_report_siblings\(\)[\s\S]*?\$\$;/);
    expect(fn).not.toBeNull();
    const body = fn[0];
    expect(body).toMatch(/t\.task_type = 'birthday_report'/);
    expect(body).toMatch(/t\.source_entity_id = new\.source_entity_id/);
    expect(body).toMatch(/t\.id <> new\.id/);
    expect(body).toMatch(/t\.status in \('pending', 'rework', 'submitted'\)/);
    expect(body).toMatch(/'Closed automatically - sent by ' \|\| v_name \|\| ' on ' \|\| v_when/);
    expect(body).toMatch(/at time zone 'America\/Los_Angeles'/);
    expect(body).toMatch(/insert into public\.task_event/);
    expect(body).toMatch(/resolved_by = 'birthday_report_sibling_close'/);
    // no double close / double event when the nested firing got there first
    expect(body).toMatch(/and t\.status in \('pending', 'rework', 'submitted'\);\s+if not found then\s+continue;/);
    // completer's own alert resolved; names trimmed part by part
    expect(body).toMatch(/resolved_by = 'birthday_report_done'/);
    expect(body).toMatch(/btrim\(btrim\(coalesce\(up\.first_name, ''\)\) \|\| ' ' \|\| btrim\(coalesce\(up\.last_name, ''\)\)\)/);
    expect(sqlOnly).toMatch(/create trigger trg_task_close_birthday_report_siblings\s+after update of status on public\.task/);
    expect(sqlOnly).toMatch(/when \(new\.task_type = 'birthday_report'\s+and new\.status = 'approved'\s+and old\.status is distinct from 'approved'\)/);
  });
});

describe("RSC coverage assignees (vacant RSC seat, 2026-10-16)", () => {
  const COVERAGE = "supabase/migrations/20261016225120_birthday_report_rsc_coverage_assignees.sql";
  const cov = fs.readFileSync(path.join(root, COVERAGE), "utf8").replace(/--[^\n]*/g, "");

  it("sets birthday_report_extra_assignees to Nina, Esther and Desiree, overwriting the empty seed", () => {
    expect(cov).toMatch(/'birthday_report_extra_assignees',\s*'ninaj1984@gmail\.com,tikotikocaesther@gmail\.com,bookkeeping\.department02@gmail\.com'/);
    expect(cov).toMatch(/on conflict \(key\) do update set value = excluded\.value/);
  });

  it("is data only: touches no other key, table or function", () => {
    expect(cov.match(/app_config/g)).toHaveLength(1);
    expect(cov).not.toMatch(/create|alter|drop|grant|revoke|cron\./i);
  });
});
