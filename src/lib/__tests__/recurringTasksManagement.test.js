import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  canAccess, canViewRecurringTasks, RECURRING_TASKS_PATH,
} from "@/lib/permissions";
import { buildNavGroups } from "@/lib/navConfig";
import { RECURRING_TASK_MANAGER_ROLES, canManageRecurringTasks } from "@/lib/recurringTasks";
import {
  CADENCES, DUE_RULES, MODES, NON_WORK_DAY_RULES, PRIORITIES, RULE_CHOICE_CADENCES, TASK_DEPARTMENTS,
  WEEKDAYS, anchorChangeWarning, blankDraft, cadenceWords, draftFromTemplate, dueWords, formatDateWords,
  isCountedMiss, isoWeekday, jobStateSentence, missKindLabel, needsAnchorWarning, nonWorkDayWords, ordinal,
  pausedLabel, recipientReasonLabel, scheduleSentence, templateRowForSave, unpauseConfirmSentence,
  validateTemplateDraft,
} from "@/lib/recurringTaskSchedule";

const root = process.cwd();
const read = p => fs.readFileSync(path.join(root, p), "utf8");

const MIG_BASE = "supabase/migrations/20261117180100_recurring_tasks.sql";
const MIG_PAYOUT = "supabase/migrations/20261118044356_recurring_tasks_payout_templates.sql";
const MIG_SCREEN = "supabase/migrations/20261119020205_recurring_tasks_management_screen.sql";
const API_FILE = "src/lib/recurringTasksApi.js";

const sqlBase = read(MIG_BASE);
const sqlPayout = read(MIG_PAYOUT);
const sqlScreen = read(MIG_SCREEN);
const apiSource = read(API_FILE);

// ─────────────────────────────────────────────────────────────────────────────
// 1. The gate. One role list, and it must equal the database's.
// ─────────────────────────────────────────────────────────────────────────────
describe("role gate matches the database", () => {
  it("the client role set equals can_manage_recurring_tasks()'s role list", () => {
    const fn = sqlBase.slice(sqlBase.indexOf("function public.can_manage_recurring_tasks"));
    const where = fn.slice(fn.indexOf("fa.assigned_role in ("), fn.indexOf(")\n  );"));
    const sqlRoles = [...where.matchAll(/'([a-z_]+)'/g)].map(m => m[1]).sort();
    expect(sqlRoles).toEqual(["app_manager", "executive_director"]);
    expect(sqlRoles).toEqual([...RECURRING_TASK_MANAGER_ROLES].sort());
  });

  it("there is exactly ONE role list: permissions.js imports it, never re-declares it", () => {
    const perms = read("src/lib/permissions.js");
    expect(perms).toContain('import { canManageRecurringTasks } from "@/lib/recurringTasks"');
    // No second literal copy of the pair anywhere in permissions.js.
    expect(perms).not.toMatch(/RECURRING_TASK_MANAGER_ROLES\s*=\s*new Set/);
  });

  it("canManageRecurringTasks / canViewRecurringTasks allow the two roles only", () => {
    for (const r of ["executive_director", "app_manager"]) {
      expect(canManageRecurringTasks(r)).toBe(true);
      expect(canViewRecurringTasks(r)).toBe(true);
    }
    for (const r of [
      "office_manager", "compliance_manager", "accounting_manager", "resident_services_coordinator",
      "home_director", "home_admin", "placement_agent", "caregiver", "it_department", "staff",
      "", null, undefined,
    ]) {
      expect(canManageRecurringTasks(r)).toBe(false);
      expect(canViewRecurringTasks(r)).toBe(false);
    }
  });

  it("the route allows the two roles and refuses everyone else", () => {
    expect(canAccess("executive_director", "user", RECURRING_TASKS_PATH)).toBe(true);
    expect(canAccess("app_manager", "user", RECURRING_TASKS_PATH)).toBe(true);
    for (const r of [
      "office_manager", "compliance_manager", "accounting_manager", "resident_services_coordinator",
      "home_director", "home_admin", "placement_agent", "caregiver", "it_department", undefined,
    ]) {
      expect(canAccess(r, "user", RECURRING_TASKS_PATH)).toBe(false);
    }
  });

  it("a platform admin, an additional role and a tab grant do NOT widen it", () => {
    expect(canAccess("caregiver", "admin", RECURRING_TASKS_PATH)).toBe(false);
    expect(canAccess("office_manager", "admin", RECURRING_TASKS_PATH)).toBe(false);
    // executive_director held as an ADDITIONAL role is not the primary role.
    expect(canAccess("placement_agent", "user", RECURRING_TASKS_PATH, ["executive_director"])).toBe(false);
    expect(canAccess("compliance_manager", "user", RECURRING_TASKS_PATH, [], ["Executive"])).toBe(false);
    expect(canAccess("home_director", "user", RECURRING_TASKS_PATH, [], ["Reports", "Compliance"])).toBe(false);
  });

  it("the path test ignores case and a trailing slash", () => {
    expect(canAccess("home_director", "user", "/Recurring-Tasks/")).toBe(false);
    expect(canAccess("executive_director", "user", "/Recurring-Tasks/")).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. The sidebar entry — removed in both directions, like Lawsuits.
// ─────────────────────────────────────────────────────────────────────────────
describe("sidebar entry", () => {
  const execItems = (role, platform = "user", extra = [], tabs = []) =>
    buildNavGroups(role, platform, extra, tabs).find(g => g.label === "Executive")?.items.map(i => i.label) || [];

  it("appears in Executive for both allowed roles", () => {
    for (const r of ["executive_director", "app_manager"]) {
      expect(execItems(r)).toContain("Recurring Tasks");
    }
  });

  it("never appears for any other role, with or without a tab grant", () => {
    for (const r of [
      "office_manager", "compliance_manager", "accounting_manager", "resident_services_coordinator",
      "home_director", "home_admin", "placement_agent", "caregiver", "it_department",
    ]) {
      for (const tabs of [[], ["Executive"], ["Reports"], ["Compliance"], ["Payroll"]]) {
        const all = buildNavGroups(r, "user", [], tabs).flatMap(g => g.items);
        expect(all.some(i => i.path === RECURRING_TASKS_PATH)).toBe(false);
      }
    }
  });

  it("a platform admin with a refused functional role still never sees it", () => {
    const all = buildNavGroups("caregiver", "admin", [], ["Executive"]).flatMap(g => g.items);
    expect(all.some(i => i.path === RECURRING_TASKS_PATH)).toBe(false);
  });

  it("is registered as a route and as a searchable page", () => {
    expect(read("src/AuthenticatedRoutes.jsx")).toContain('path="/recurring-tasks"');
    expect(read("src/lib/searchablePages.js")).toContain('path: "/recurring-tasks"');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. The screen cannot start anything. This is the safety contract.
// ─────────────────────────────────────────────────────────────────────────────
describe("the screen can never start the schedule", () => {
  it("the api module never names the generator or any cron call", () => {
    for (const forbidden of [
      "generate_recurring_tasks",
      "preview_recurring_tasks",
      "cron.alter_job",
      "alter_job",
      "cron.schedule",
      "recurring_task_reassign_open",
    ]) {
      expect(apiSource).not.toContain(`"${forbidden}"`);
      expect(apiSource).not.toContain(`'${forbidden}'`);
    }
  });

  it("no file under the screen calls the generator, reassign, or a cron change", () => {
    const files = [
      API_FILE,
      "src/pages/RecurringTasks.jsx",
      "src/lib/recurringTaskSchedule.js",
      "src/components/recurring/RecurringJobBanner.jsx",
      "src/components/recurring/RecurringTemplateCard.jsx",
      "src/components/recurring/RecurringTemplateDialog.jsx",
      "src/components/recurring/RecurringMissesPanel.jsx",
    ];
    for (const f of files) {
      const src = read(f);
      expect(src).not.toMatch(/rpc\(\s*["'](generate_recurring_tasks|recurring_task_reassign_open)["']/);
      // The banner prints the enabling statement as copyable text inside a
      // <pre>; it must never be handed to the database.
      expect(src).not.toMatch(/rpc\([^)]*alter_job/);
      expect(src).not.toMatch(/from\(\s*["']holidays["']\s*\)/);
    }
  });

  it("the banner's enabling SQL is a displayed string, not a call", () => {
    const banner = read("src/components/recurring/RecurringJobBanner.jsx");
    expect(banner).toContain("ENABLE_JOB_SQL");
    expect(banner).toContain("active := true");
    expect(banner).not.toContain("supabase");
  });

  it("the migration adds no write of any kind", () => {
    const body = sqlScreen
      .split("\n")
      .filter(l => !l.trim().startsWith("--"))
      .join("\n");
    for (const forbidden of [
      "insert into", "update ", "delete from", "truncate", "create table", "alter table",
      "drop function", "drop table", "create policy", "create trigger", "cron.schedule",
      "cron.alter_job", "cron.unschedule",
    ]) {
      expect(body.toLowerCase()).not.toContain(forbidden);
    }
  });

  it("the migration's three functions are read-only, gated, and granted to authenticated only", () => {
    const names = ["recurring_task_next_dates", "recurring_task_job_state", "recurring_task_overview"];
    for (const n of names) {
      expect(sqlScreen).toContain(`create or replace function public.${n}(`);
      // Each one checks the same predicate and raises 42501.
      const fn = sqlScreen.slice(sqlScreen.indexOf(`create or replace function public.${n}(`));
      const head = fn.slice(0, fn.indexOf("$$;"));
      expect(head).toContain("public.can_manage_recurring_tasks()");
      expect(head).toContain("errcode = '42501'");
      expect(head).toContain("stable");
      expect(head).toContain("security definer");
      expect(head).toContain("set search_path = public, pg_temp");
    }
    expect(sqlScreen).toMatch(/revoke all on function public\.recurring_task_next_dates\(uuid, int, date\) from public, anon, service_role;/);
    expect(sqlScreen).toMatch(/revoke all on function public\.recurring_task_job_state\(\) from public, anon, service_role;/);
    expect(sqlScreen).toMatch(/revoke all on function public\.recurring_task_overview\(int\) from public, anon, service_role;/);
    expect((sqlScreen.match(/grant execute on function public\.recurring_task_\w+\([^)]*\) to authenticated;/g) || []).length).toBe(3);
  });

  it("the job reader hard-codes the job name and never returns the command", () => {
    const fn = sqlScreen.slice(sqlScreen.indexOf("function public.recurring_task_job_state"));
    const body = fn.slice(0, fn.indexOf("$$;"));
    expect(body).toContain("j.jobname = 'recurring-tasks-daily'");
    expect(body).not.toMatch(/\bj\.command\b/);
    // No parameter: it cannot be aimed at another job.
    expect(sqlScreen).toContain("create or replace function public.recurring_task_job_state()");
  });

  it("the unpause sentence says plainly that nothing starts while the job is off", () => {
    const off = unpauseConfirmSentence("Daily office cleaning", false);
    expect(off).toContain("starts nothing");
    expect(off).toContain("daily job is OFF");
    expect(off).toContain("cannot turn the job on");
    const on = unpauseConfirmSentence("Daily office cleaning", true);
    expect(on).toContain("daily job is ON");
    expect(on).not.toContain("starts nothing");
  });

  it("the banner's three states read differently and 'not registered' is never 'on'", () => {
    expect(jobStateSentence(null)).toContain("NOT REGISTERED");
    expect(jobStateSentence({ active: false })).toContain("OFF");
    expect(jobStateSentence({ active: true })).toContain("ON");
    expect(jobStateSentence(null)).not.toContain("is ON");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. Pause/unpause changes exactly one template, one column.
// ─────────────────────────────────────────────────────────────────────────────
describe("pause / unpause touches one row and one column", () => {
  let calls;

  beforeEach(() => {
    calls = [];
    vi.resetModules();
  });

  async function loadApiWithSpy() {
    calls = [];
    vi.doMock("@/lib/supabaseClient", () => {
      const chain = () => {
        const self = {
          update(payload) { calls.push(["update", payload]); return self; },
          insert(payload) { calls.push(["insert", payload]); return self; },
          eq(col, val) { calls.push(["eq", col, val]); return self; },
          select(cols) { calls.push(["select", cols]); return self; },
          order() { return self; },
          limit() { return self; },
          gte() { return self; },
          single() { return Promise.resolve({ data: { id: "x" }, error: null }); },
          then(res) { return Promise.resolve({ data: [], error: null }).then(res); },
        };
        return self;
      };
      return {
        supabase: {
          from(table) { calls.push(["from", table]); return chain(); },
          rpc(name, args) { calls.push(["rpc", name, args]); return Promise.resolve({ data: [], error: null }); },
        },
      };
    });
    return import("@/lib/recurringTasksApi");
  }

  it("sends only { is_paused } for exactly one id", async () => {
    const api = await loadApiWithSpy();
    await api.setTemplatePaused("abc-123", false);

    expect(calls).toContainEqual(["from", "recurring_task_template"]);
    const update = calls.find(c => c[0] === "update");
    expect(update).toBeTruthy();
    expect(Object.keys(update[1])).toEqual(["is_paused"]);
    expect(update[1].is_paused).toBe(false);

    const eqs = calls.filter(c => c[0] === "eq");
    expect(eqs).toEqual([["eq", "id", "abc-123"]]);
  });

  it("coerces to a real boolean and still sends one key only", async () => {
    const api = await loadApiWithSpy();
    await api.setTemplatePaused("abc-123", 1);
    const update = calls.find(c => c[0] === "update");
    expect(update[1]).toEqual({ is_paused: true });
  });

  it("refuses to run without a template id, so it can never be an unscoped update", async () => {
    const api = await loadApiWithSpy();
    await expect(api.setTemplatePaused(null, false)).rejects.toThrow(/needs a template id/);
    expect(calls.some(c => c[0] === "update")).toBe(false);
  });

  it("a new template is created paused whatever the form sent", async () => {
    const api = await loadApiWithSpy();
    await api.createTemplate({ title: "x", is_paused: false });
    const insert = calls.find(c => c[0] === "insert");
    expect(insert[1].is_paused).toBe(true);
  });

  it("updateTemplate is scoped to one id too", async () => {
    const api = await loadApiWithSpy();
    await api.updateTemplate("def-456", { title: "x" });
    expect(calls.filter(c => c[0] === "eq")).toEqual([["eq", "id", "def-456"]]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. The form's options and rules match the database's CHECK constraints.
// ─────────────────────────────────────────────────────────────────────────────
describe("form options match the database", () => {
  it("the cadence list equals recurring_task_template_cadence_check", () => {
    const c = sqlPayout.slice(sqlPayout.indexOf("add constraint recurring_task_template_cadence_check"));
    const inList = c.slice(c.indexOf("cadence in ("), c.indexOf("));"));
    const sqlCadences = [...inList.matchAll(/'([a-z_]+)'/g)].map(m => m[1]).sort();
    expect(sqlCadences).toEqual(CADENCES.map(x => x.value).sort());
  });

  // The values inside one `<column> in (...)` list, and NOT a character more:
  // a fixed-width window runs on into the next column's CHECK and silently
  // merges two lists (priority's values leaking into task_department's, for
  // one), which would make this test pass on the wrong data.
  const inList = (sql, needle) => {
    const at = sql.indexOf(needle);
    expect(at).toBeGreaterThan(-1);
    const from = at + needle.length;
    const to = sql.indexOf(")", from);
    expect(to).toBeGreaterThan(from);
    return [...sql.slice(from, to).matchAll(/'([a-z_]+)'/g)].map(m => m[1]).sort();
  };

  it("the due rules, modes, priorities and non-work-day rules match their checks", () => {
    expect(inList(sqlBase, "due_rule in (")).toEqual(DUE_RULES.map(x => x.value).sort());
    expect(inList(sqlBase, "mode in (")).toEqual(MODES.map(x => x.value).sort());
    expect(inList(sqlBase, "priority in (")).toEqual(PRIORITIES.map(x => x.value).sort());
    expect(inList(sqlBase, "non_work_day_rule in (")).toEqual(NON_WORK_DAY_RULES.map(x => x.value).sort());
  });

  it("the department options match task_department's check, plus the blank choice", () => {
    const sqlDepartments = inList(sqlBase, "task_department is null or task_department in (");
    const formDepartments = TASK_DEPARTMENTS.map(d => d.value).filter(Boolean).sort();
    expect(sqlDepartments).toEqual(["accounting", "office", "resident_services"]);
    expect(formDepartments).toEqual(sqlDepartments);
    expect(TASK_DEPARTMENTS.some(d => d.value === "")).toBe(true);
  });

  it("weekdays are Monday..Friday (isodow 1..5), matching the weekday CHECK", () => {
    expect(WEEKDAYS.map(d => d.value)).toEqual([1, 2, 3, 4, 5]);
    expect(sqlPayout).toContain("weekday between 1 and 5");
  });

  it("only weekly / every_other_week / monthly_day offer a non-work-day choice", () => {
    expect([...RULE_CHOICE_CADENCES].sort()).toEqual(["every_other_week", "monthly_day", "weekly"]);
    expect(nonWorkDayWords({ cadence: "work_day", non_work_day_rule: "previous" })).toBe("");
    expect(nonWorkDayWords({ cadence: "monthly_first_work_day", non_work_day_rule: "previous" })).toBe("");
    expect(nonWorkDayWords({ cadence: "weekly", non_work_day_rule: "previous" })).toContain("business day before");
    expect(nonWorkDayWords({ cadence: "weekly", non_work_day_rule: "next" })).toContain("next work day");
  });
});

describe("validateTemplateDraft refuses what the database would refuse", () => {
  const base = {
    title: "T", instructions: "Do it", recipient_kind: "person", recipient_user_id: "u1",
    mode: "shared", cadence: "work_day", due_rule: "work_days", due_work_days: 0,
    create_work_days_before: 0, start_date: "2026-11-19", priority: "normal",
  };

  it("accepts a valid draft", () => {
    expect(validateTemplateDraft(base)).toEqual([]);
  });

  it("needs a title and instructions", () => {
    expect(validateTemplateDraft({ ...base, title: "   " })).toContain("Give it a title.");
    expect(validateTemplateDraft({ ...base, instructions: "" }).join(" ")).toMatch(/what has to be done/i);
    expect(validateTemplateDraft({ ...base, title: "x".repeat(201) }).join(" ")).toMatch(/longer than 200/);
    expect(validateTemplateDraft({ ...base, instructions: "x".repeat(4001) }).join(" ")).toMatch(/longer than 4000/);
  });

  it("person XOR role (recurring_task_template_recipient_check)", () => {
    expect(validateTemplateDraft({ ...base, recipient_user_id: null }).join(" ")).toMatch(/Choose the person/);
    expect(validateTemplateDraft({ ...base, recipient_kind: "role", recipient_role: "" }).join(" "))
      .toMatch(/Choose the role/);
    expect(validateTemplateDraft({ ...base, recipient_kind: "role", recipient_role: "accounting_manager" }))
      .toEqual([]);
    expect(validateTemplateDraft({ ...base, recipient_kind: "neither" }).join(" ")).toMatch(/person or to a role/);
  });

  it("weekly needs a weekday; monthly_day needs 1..31", () => {
    expect(validateTemplateDraft({ ...base, cadence: "weekly" }).join(" ")).toMatch(/Choose a weekday/);
    expect(validateTemplateDraft({ ...base, cadence: "weekly", weekday: 6 }).join(" ")).toMatch(/Monday to Friday/);
    expect(validateTemplateDraft({ ...base, cadence: "weekly", weekday: 2 })).toEqual([]);
    expect(validateTemplateDraft({ ...base, cadence: "monthly_day" }).join(" ")).toMatch(/day of the month/);
    expect(validateTemplateDraft({ ...base, cadence: "monthly_day", month_day: 32 }).join(" ")).toMatch(/1 to 31/);
    expect(validateTemplateDraft({ ...base, cadence: "monthly_day", month_day: 31 })).toEqual([]);
  });

  it("every_other_week needs an anchor whose weekday matches (the cadence_fields CHECK)", () => {
    const d = { ...base, cadence: "every_other_week", weekday: 5 };
    expect(validateTemplateDraft(d).join(" ")).toMatch(/first date of the series/);
    // 2026-12-04 is a Friday; 2026-12-03 is a Thursday.
    expect(validateTemplateDraft({ ...d, anchor_date: "2026-12-04" })).toEqual([]);
    expect(validateTemplateDraft({ ...d, anchor_date: "2026-12-03" }).join(" ")).toMatch(/have to match/);
  });

  it("end_of_week is refused on a daily template and takes no work days", () => {
    expect(validateTemplateDraft({ ...base, due_rule: "end_of_week" }).join(" "))
      .toMatch(/every work day cannot be due at the end of the week/);
    expect(validateTemplateDraft({ ...base, cadence: "weekly", weekday: 1, due_rule: "end_of_week" })).toEqual([]);
    expect(
      validateTemplateDraft({ ...base, cadence: "weekly", weekday: 1, due_rule: "end_of_week", due_work_days: 2 })
        .join(" "),
    ).toMatch(/does not take a number of work days/);
  });

  it("due_work_days 0..30 and create_work_days_before 0..10", () => {
    expect(validateTemplateDraft({ ...base, due_work_days: 31 }).join(" ")).toMatch(/0 to 30/);
    expect(validateTemplateDraft({ ...base, due_work_days: -1 }).join(" ")).toMatch(/0 to 30/);
    expect(validateTemplateDraft({ ...base, due_work_days: 1.5 }).join(" ")).toMatch(/0 to 30/);
    expect(validateTemplateDraft({ ...base, create_work_days_before: 11 }).join(" ")).toMatch(/0 to 10/);
    expect(validateTemplateDraft({ ...base, create_work_days_before: 10 })).toEqual([]);
    expect(sqlPayout).toContain("check (create_work_days_before between 0 and 10)");
  });

  it("end_date cannot be before start_date", () => {
    expect(validateTemplateDraft({ ...base, end_date: "2026-11-18" }).join(" ")).toMatch(/before the start date/);
    expect(validateTemplateDraft({ ...base, end_date: "2026-11-19" })).toEqual([]);
  });
});

describe("templateRowForSave clears the fields the chosen cadence must leave null", () => {
  it("a monthly template keeps no leftover weekday or anchor", () => {
    const row = templateRowForSave({
      title: " T ", instructions: " do ", recipient_kind: "person", recipient_user_id: "u1",
      mode: "shared", cadence: "monthly_day", month_day: 20, weekday: 5, anchor_date: "2026-12-04",
      due_rule: "work_days", due_work_days: 2, create_work_days_before: 3,
      non_work_day_rule: "previous", start_date: "2026-11-19", priority: "normal", task_department: "",
    });
    expect(row.weekday).toBeNull();
    expect(row.anchor_date).toBeNull();
    expect(row.month_day).toBe(20);
    expect(row.title).toBe("T");
    expect(row.instructions).toBe("do");
    expect(row.task_department).toBeNull();
  });

  it("a daily template is forced back to 'next' and keeps no month_day", () => {
    const row = templateRowForSave({
      title: "T", instructions: "do", recipient_kind: "role", recipient_role: " accounting_manager ",
      include_backups: false, mode: "each", cadence: "work_day", month_day: 9, weekday: 3,
      non_work_day_rule: "previous", due_rule: "work_days", due_work_days: 0,
      create_work_days_before: 0, start_date: "2026-11-19", priority: "low",
    });
    expect(row.non_work_day_rule).toBe("next");
    expect(row.month_day).toBeNull();
    expect(row.weekday).toBeNull();
    expect(row.recipient_role).toBe("accounting_manager");
    expect(row.recipient_user_id).toBeNull();
    expect(row.include_backups).toBe(false);
  });

  it("end_of_week forces due_work_days to 0", () => {
    const row = templateRowForSave({
      title: "T", instructions: "do", recipient_kind: "person", recipient_user_id: "u1", mode: "shared",
      cadence: "weekly", weekday: 1, due_rule: "end_of_week", due_work_days: 4,
      create_work_days_before: 0, start_date: "2026-11-19", priority: "normal",
    });
    expect(row.due_work_days).toBe(0);
    expect(row.due_rule).toBe("end_of_week");
  });

  it("never sends a stamp column or last_created_date (the trigger owns those)", () => {
    const row = templateRowForSave({
      ...draftFromTemplate({ title: "T", instructions: "do", recipient_kind: "person", recipient_user_id: "u1" }),
      cadence: "work_day", due_rule: "work_days", start_date: "2026-11-19",
    });
    for (const forbidden of ["id", "created_at", "created_by", "updated_at", "updated_by", "last_created_date", "is_paused"]) {
      expect(Object.prototype.hasOwnProperty.call(row, forbidden)).toBe(false);
    }
  });

  it("a blank draft round-trips through draftFromTemplate unchanged in shape", () => {
    const blank = blankDraft("2026-11-19");
    expect(blank.is_paused).toBeUndefined();
    expect(blank.start_date).toBe("2026-11-19");
    expect(Object.keys(draftFromTemplate(blank)).sort()).toEqual(Object.keys(blank).sort());
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. The schedule in words — one case per shape that is live today.
// ─────────────────────────────────────────────────────────────────────────────
describe("schedule in words", () => {
  it("every work day, due the same day", () => {
    expect(scheduleSentence({
      cadence: "work_day", due_rule: "work_days", due_work_days: 0, start_date: "2026-11-16",
    })).toBe("Every work day, due the same day, from 16 Nov 2026");
  });

  it("weekly, moved to the next work day, due the same day", () => {
    expect(scheduleSentence({
      cadence: "weekly", weekday: 2, non_work_day_rule: "next", due_rule: "work_days", due_work_days: 0,
    })).toBe("Every Tuesday, moved to the next work day when that is not a work day, due the same day");
  });

  it("weekly, due the last work day of that week (the insurance check)", () => {
    expect(scheduleSentence({
      cadence: "weekly", weekday: 1, non_work_day_rule: "next", due_rule: "end_of_week", due_work_days: 0,
    })).toBe(
      "Every Monday, moved to the next work day when that is not a work day, due the last work day of that week",
    );
  });

  it("the first work day of the month, due 5 work days later", () => {
    expect(scheduleSentence({
      cadence: "monthly_first_work_day", due_rule: "work_days", due_work_days: 5,
    })).toBe("The first work day of the month, due 5 work days after it is created");
  });

  it("every other Friday from an anchor, created and due early (Caregiver payout prep)", () => {
    expect(scheduleSentence({
      cadence: "every_other_week", weekday: 5, anchor_date: "2026-12-04", non_work_day_rule: "previous",
      create_work_days_before: 4, due_rule: "work_days", due_work_days: 2, start_date: "2026-11-18",
    })).toBe(
      "Every other Friday, starting 4 Dec 2026, moved to the business day before when that is not a work day, " +
        "created 4 work days before that date, due 2 work days after it is created, from 18 Nov 2026",
    );
  });

  it("a day of the month, business day before, created 3 early (Admin payout prep (20th))", () => {
    expect(scheduleSentence({
      cadence: "monthly_day", month_day: 20, non_work_day_rule: "previous", create_work_days_before: 3,
      due_rule: "work_days", due_work_days: 2, start_date: "2026-11-18",
    })).toBe(
      "The 20th of the month, moved to the business day before when that is not a work day, created 3 work days " +
        "before that date, due 2 work days after it is created, from 18 Nov 2026",
    );
  });

  it("shows an end date when there is one", () => {
    expect(scheduleSentence({
      cadence: "work_day", due_rule: "work_days", due_work_days: 0,
      start_date: "2026-11-16", end_date: "2026-12-31",
    })).toBe("Every work day, due the same day, from 16 Nov 2026 until 31 Dec 2026");
  });

  it("says so when there is no schedule yet rather than inventing one", () => {
    expect(cadenceWords({})).toBe("(no schedule set)");
    expect(cadenceWords({ cadence: "weekly" })).toBe("Every (no weekday)");
  });

  it("the singular / plural of a one-day due rule", () => {
    expect(dueWords({ due_rule: "work_days", due_work_days: 1 })).toBe("due 1 work day after it is created");
    expect(dueWords({ due_rule: "work_days", due_work_days: 2 })).toBe("due 2 work days after it is created");
  });

  it("ordinals and dates", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 20, 21, 22, 23, 31].map(ordinal))
      .toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "20th", "21st", "22nd", "23rd", "31st"]);
    expect(formatDateWords("2026-12-04")).toBe("4 Dec 2026");
    expect(formatDateWords("2027-01-01")).toBe("1 Jan 2027");
    expect(formatDateWords(null)).toBe("");
    expect(formatDateWords("not-a-date")).toBe("");
    expect(formatDateWords("2026-12-04T00:00:00Z")).toBe("4 Dec 2026");
  });

  it("isoWeekday matches the database's isodow (Mon=1 .. Sun=7)", () => {
    expect(isoWeekday("2026-12-04")).toBe(5);   // Friday
    expect(isoWeekday("2026-11-16")).toBe(1);   // Monday
    expect(isoWeekday("2026-11-22")).toBe(7);   // Sunday
    expect(isoWeekday("rubbish")).toBeNull();
  });

  it("paused label is the template's own switch", () => {
    expect(pausedLabel({ is_paused: true })).toBe("Paused");
    expect(pausedLabel({ is_paused: false })).toBe("On");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. Renaming is allowed; an anchor change warns and does not block.
// ─────────────────────────────────────────────────────────────────────────────
describe("renaming and the anchor warning (owner decisions 2026-11-19)", () => {
  it("a rename produces no validation error", () => {
    const row = templateRowForSave({
      title: "A brand new name", instructions: "do", recipient_kind: "person", recipient_user_id: "u1",
      mode: "shared", cadence: "work_day", due_rule: "work_days", due_work_days: 0,
      create_work_days_before: 0, start_date: "2026-11-19", priority: "normal",
    });
    expect(validateTemplateDraft({ ...row, recipient_user_id: "u1" })).toEqual([]);
    expect(row.title).toBe("A brand new name");
  });

  it("an anchor change warns, naming both dates, and is never an error", () => {
    const before = { cadence: "every_other_week", anchor_date: "2026-12-04" };
    const after = { cadence: "every_other_week", anchor_date: "2026-12-11" };
    expect(needsAnchorWarning(before, after)).toBe(true);
    const warning = anchorChangeWarning(before.anchor_date, after.anchor_date);
    expect(warning).toContain("whole series");
    expect(warning).toContain("4 Dec 2026");
    expect(warning).toContain("11 Dec 2026");
    // It is a warning, not a validation failure.
    expect(validateTemplateDraft({
      title: "T", instructions: "do", recipient_kind: "person", recipient_user_id: "u1", mode: "shared",
      cadence: "every_other_week", weekday: 5, anchor_date: "2026-12-11", due_rule: "work_days",
      due_work_days: 0, create_work_days_before: 0, start_date: "2026-11-19", priority: "normal",
    })).toEqual([]);
  });

  it("no warning when the anchor did not change, or the cadence is not every_other_week", () => {
    expect(needsAnchorWarning(
      { cadence: "every_other_week", anchor_date: "2026-12-04" },
      { cadence: "every_other_week", anchor_date: "2026-12-04" },
    )).toBe(false);
    expect(needsAnchorWarning(
      { cadence: "weekly", anchor_date: null },
      { cadence: "every_other_week", anchor_date: "2026-12-04" },
    )).toBe(false);
    expect(anchorChangeWarning("2026-12-04", "2026-12-04")).toBeNull();
    expect(anchorChangeWarning(null, "2026-12-04")).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 8. Misses: only 'not_completed' counts.
// ─────────────────────────────────────────────────────────────────────────────
describe("misses", () => {
  it("the three kinds match recurring_task_miss's kind CHECK", () => {
    const at = sqlBase.indexOf("kind            text not null check (kind in (");
    const seg = sqlBase.slice(at, at + 160);
    const sqlKinds = [...seg.matchAll(/'([a-z_]+)'/g)].map(m => m[1]).sort();
    expect(sqlKinds).toEqual(["merged_holiday", "not_completed", "skipped_day"]);
  });

  it("only not_completed is counted as a real miss", () => {
    expect(isCountedMiss("not_completed")).toBe(true);
    expect(isCountedMiss("skipped_day")).toBe(false);
    expect(isCountedMiss("merged_holiday")).toBe(false);
    expect(isCountedMiss("anything else")).toBe(false);
  });

  it("the information-only kinds say so in their label", () => {
    expect(missKindLabel("not_completed")).toBe("Missed");
    expect(missKindLabel("skipped_day")).toContain("information");
    expect(missKindLabel("merged_holiday")).toContain("information");
  });

  it("the overview separates the counted misses from the information ones", () => {
    const fn = sqlScreen.slice(sqlScreen.indexOf("function public.recurring_task_overview"));
    expect(fn).toContain("m.kind = 'not_completed'");
    expect(fn).toContain("m.kind <> 'not_completed'");
    expect(fn).toContain("misses_not_completed_90d");
  });

  it("misses are read through the view, and the panel never writes", () => {
    expect(apiSource).toContain('from("recurring_task_missed")');
    expect(apiSource).not.toMatch(/from\(\s*["']recurring_task_miss["']\s*\)/);
    const panel = read("src/components/recurring/RecurringMissesPanel.jsx");
    expect(panel).not.toContain("supabase");
  });

  it("the misses read stays well under PostgREST's silent 1,000-row cap", async () => {
    const { MISSES_PAGE_SIZE } = await import("@/lib/recurringTasksApi");
    expect(MISSES_PAGE_SIZE).toBeLessThan(1000);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 9. Recipient reasons line up with recurring_task_recipients()'s own strings.
// ─────────────────────────────────────────────────────────────────────────────
describe("recipient reasons", () => {
  it("every reason the database returns has a label", () => {
    const fn = sqlBase.slice(
      sqlBase.indexOf("function public.recurring_task_recipients"),
      sqlBase.indexOf("function public.recurring_task_platform_owner"),
    );
    for (const reason of ["named person", "main role", "backup (additional role)"]) {
      expect(fn).toContain(`'${reason}'`);
      expect(recipientReasonLabel(reason)).not.toBe(reason);
      expect(recipientReasonLabel(reason).length).toBeGreaterThan(0);
    }
    // The generator adds the fallback reason itself.
    expect(sqlPayout).toContain("'fallback (no active recipient)'");
    expect(recipientReasonLabel("fallback (no active recipient)")).toContain("Fallback");
  });

  it("an unknown reason falls through unchanged rather than being dropped", () => {
    expect(recipientReasonLabel("something new")).toBe("something new");
    expect(recipientReasonLabel(null)).toBe("");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 10. task_department is a label, and the form says so.
// ─────────────────────────────────────────────────────────────────────────────
describe("task_department is a label only", () => {
  it("the template's department is copied to task.department and nothing else reads it", () => {
    const fn = sqlBase.slice(sqlBase.indexOf("function public.recurring_task_insert_copy"));
    const head = fn.slice(0, fn.indexOf("$$;"));
    expect(head).toContain("p_template.task_department");
    // The assignee comes from the recipient argument, never from the department.
    expect(head).toContain("assigned_to");
    expect(head).toContain("p_assignee");
    expect(head).not.toContain("task_department_default");
  });

  it("the note on the form says it routes nothing", async () => {
    const { TASK_DEPARTMENT_NOTE } = await import("@/lib/recurringTaskSchedule");
    expect(TASK_DEPARTMENT_NOTE).toMatch(/does not change who gets the task/i);
    expect(read("src/components/recurring/RecurringTemplateDialog.jsx")).toContain("TASK_DEPARTMENT_NOTE");
  });
});
