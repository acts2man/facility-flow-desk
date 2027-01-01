// The two appointment tasks: the client rules, and the migration's own safety properties pinned against its text.
// Reading the SQL is deliberate: the engine is in the database, so a test that only checked the JS would pass while the
// rule it describes had been taken out of the migration.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  APPOINTMENT_PREP_TASK_TYPE, APPOINTMENT_FOLLOWUP_TASK_TYPE, APPOINTMENT_TASK_TYPES,
  APPOINTMENT_TASK_SOURCE_ENTITY_TYPE, APPOINTMENT_TASKS_SWITCH_KEY, APPOINTMENT_TASK_EXCLUDED_HOME_NUMBERS,
  isAppointmentTaskType, appointmentPrepDueDate, appointmentFollowupDueDate, appointmentTaskDueDates,
  isWeekend, appointmentTaskStates,
} from "@/lib/appointmentTasks";

const ROOT = path.resolve(__dirname, "../../..");
const MIGRATION = path.join(ROOT, "supabase/migrations/20261212124900_appointment_overseer_tasks.sql");
const ROLLBACK = path.join(ROOT, "supabase/rollbacks/20261212124900_rollback_appointment_overseer_tasks.sql");
const SWEEP = path.join(ROOT, "supabase/functions/task-reminder-sweep/index.ts");
const sql = fs.readFileSync(MIGRATION, "utf8");
const rollback = fs.readFileSync(ROLLBACK, "utf8");
const sweep = fs.readFileSync(SWEEP, "utf8");
// Everything below the signature lines, so a rule quoted in the header comment cannot stand in for the real thing.
const body = sql.slice(sql.indexOf("-- ── 1. the switch"));
// The same again with every `--` comment line stripped, for the "it never touches X" assertions: a name mentioned in a
// comment that explains why the engine does NOT use it must not make those checks pass or fail.
const code = body.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

describe("task types and keys", () => {
  it("the two types, in pair order", () => {
    expect(APPOINTMENT_TASK_TYPES).toEqual(["appointment_prep", "appointment_followup"]);
  });
  it("isAppointmentTaskType", () => {
    expect(isAppointmentTaskType("appointment_prep")).toBe(true);
    expect(isAppointmentTaskType("appointment_followup")).toBe(true);
    for (const other of ["walkthrough_item", "past_due_timesheets", "recurring_task", "task", "", null, undefined]) {
      expect(isAppointmentTaskType(other)).toBe(false);
    }
  });
  it("every constant the JS names is the one the migration uses", () => {
    for (const t of APPOINTMENT_TASK_TYPES) expect(body).toContain(`'${t}'`);
    expect(code).toMatch(new RegExp(`c_src\\s+constant text := '${APPOINTMENT_TASK_SOURCE_ENTITY_TYPE}'`));
    expect(body).toContain(`'${APPOINTMENT_TASKS_SWITCH_KEY}'`);
  });
  it("the excluded home number is the Care Home Reports list, not a second copy", () => {
    expect(APPOINTMENT_TASK_EXCLUDED_HOME_NUMBERS).toEqual(["5"]);
    expect(body).toContain("btrim(f.home_number) <> '5'");
  });
});

describe("due dates: the literal calendar day before and after, no weekend rule", () => {
  it("day before and day after", () => {
    expect(appointmentPrepDueDate("2026-12-17")).toBe("2026-12-16");
    expect(appointmentFollowupDueDate("2026-12-17")).toBe("2026-12-18");
  });
  it("both at once", () => {
    expect(appointmentTaskDueDates("2026-12-17")).toEqual({
      appointment_prep: "2026-12-16", appointment_followup: "2026-12-18",
    });
  });
  it("crosses a month boundary", () => {
    expect(appointmentPrepDueDate("2027-01-01")).toBe("2026-12-31");
    expect(appointmentFollowupDueDate("2026-12-31")).toBe("2027-01-01");
  });
  it("crosses a leap day", () => {
    expect(appointmentPrepDueDate("2028-03-01")).toBe("2028-02-29");
    expect(appointmentFollowupDueDate("2028-02-28")).toBe("2028-02-29");
  });
  it("a Monday appointment puts get-ready on the SUNDAY (no shift — the owner gave no weekend rule)", () => {
    const monday = "2026-12-14";
    expect(new Date(`${monday}T00:00:00Z`).getUTCDay()).toBe(1);
    expect(appointmentPrepDueDate(monday)).toBe("2026-12-13");
    expect(isWeekend(appointmentPrepDueDate(monday))).toBe(true);
  });
  it("a Friday appointment puts record-the-outcome on the SATURDAY", () => {
    const friday = "2026-12-18";
    expect(new Date(`${friday}T00:00:00Z`).getUTCDay()).toBe(5);
    expect(appointmentFollowupDueDate(friday)).toBe("2026-12-19");
    expect(isWeekend(appointmentFollowupDueDate(friday))).toBe(true);
  });
  it("a missing or malformed date gives null, never a guess", () => {
    for (const bad of [null, undefined, "", "   ", "17/12/2026", "2026-13-01x", "not a date"]) {
      expect(appointmentPrepDueDate(bad)).toBeNull();
      expect(appointmentFollowupDueDate(bad)).toBeNull();
    }
  });
  it("the migration does the same arithmetic and does not shift for a weekend", () => {
    expect(body).toContain("v_prep_due := v_appt.appointment_date - 1;");
    expect(body).toContain("v_foll_due := v_appt.appointment_date + 1;");
    // No work-day helper is called anywhere in the engine.
    expect(code).not.toMatch(/past_due_task_due_date|add_work_days|is_work_day|recurring_task_shift/);
  });
});

describe("what each appointment status does to the pair", () => {
  it("scheduled: both open", () => {
    expect(appointmentTaskStates("scheduled")).toEqual({ appointment_prep: "open", appointment_followup: "open" });
  });
  it("cancelled: the day-before closes, the day-after STAYS OPEN to record the cancellation", () => {
    expect(appointmentTaskStates("cancelled")).toEqual({ appointment_prep: "closed", appointment_followup: "open" });
  });
  it("completed: the day-after closes, the day-before is left as it is", () => {
    expect(appointmentTaskStates("completed")).toEqual({ appointment_prep: "open", appointment_followup: "closed" });
  });
  it("a status nobody has seen before leaves both open", () => {
    for (const s of ["", null, "no_show", "rescheduled"]) {
      expect(appointmentTaskStates(s)).toEqual({ appointment_prep: "open", appointment_followup: "open" });
    }
  });
  it("the migration closes the prep task on cancelled and the follow-up on completed", () => {
    expect(body).toContain("if v_appt.status = 'cancelled' then");
    expect(body).toContain("v_appt.status = 'completed', p_dry_run);");
  });
});

describe("the migration's safety properties", () => {
  it("one pair per appointment, by a unique index", () => {
    expect(body).toContain("create unique index if not exists uq_task_appointment_pair_once");
    expect(body).toContain("on public.task (source_entity_id, task_type)");
    expect(body).toContain("where task_type in ('appointment_prep', 'appointment_followup')");
  });
  it("the switch is seeded FALSE and a re-apply never flips it on", () => {
    expect(body).toMatch(/insert into public\.overseer_rule[\s\S]*'appointment_tasks_enabled', 'false'::jsonb/);
    expect(body).toContain("on conflict (key) do nothing");
  });
  it("the engine reads the switch first and does nothing while it is off", () => {
    expect(body).toContain("if not public.appointment_tasks_enabled() then");
    expect(body).toContain("'switch off: nothing to do'");
  });
  it("the home comes from the Assignment chain, never resident.assigned_facility_id", () => {
    expect(body).toMatch(/from public\.assignment a\s*\n\s*join public\.bed b\s+on b\.id\s+= a\.bed_id\s*\n\s*join public\.room rm on rm\.id = b\.room_id/);
    expect(code).not.toContain("assigned_facility_id");
  });
  it("the overseer is asked through overseer__my_homes(), and never guessed", () => {
    expect(body).toContain("public.overseer__my_homes()");
    expect(body).toContain("if v_n = 1 then return v_found; end if;");
    // nobody, or more than one, falls through to null
    expect(body).toMatch(/return null;\s*\n\s*end;\s*\n\s*\$\$;/);
  });
  it("an inactive or task-excluded overseer login is skipped", () => {
    expect(body).toContain("coalesce(up.is_active, false)");
    expect(body).toContain("not coalesce(up.exclude_from_task_assignment, false)");
  });
  it("it writes NO system_alert, no thread, no message and no money row", () => {
    expect(code).not.toMatch(/system_alert|communication_thread|communication_message/);
    expect(code).not.toMatch(/accounting_invoice|accounting_payment|contractor_payment|check_register|billing_profile|payer_alias|placement_payout|pni_transaction/);
  });
  it("reviewer_id is the assignee, so Mark done closes the task", () => {
    expect(body).toContain("reviewer_id = p_assignee");
  });
  it("a reschedule clears original_due_date so lateness counts from the current date", () => {
    expect(body).toContain("update public.task tk set original_due_date = null");
  });
  it("only this file's cancellation close is ever reopened", () => {
    expect(body).toContain("coalesce(v_t.review_note, '') = c_cancelled and not p_close_approved");
    expect(body).toContain("'already closed: left as it is'");
  });
  it("the trigger can never break an appointment save", () => {
    expect(body).toMatch(/exception when others then\s*\n\s*raise warning 'appointment_task_from_appointment/);
    expect(body).toContain("after insert or update or delete on public.resident_transportation");
  });
  it("nothing is backfilled: no sweep and no cron job", () => {
    expect(code).not.toMatch(/cron\.schedule|cron\.alter_job/);
  });
  it("it adds no column, no CHECK and no policy to resident_transportation, and drops none of its triggers", () => {
    expect(code).not.toMatch(/alter table public\.resident_transportation/);
    expect(code).not.toMatch(/trg_transport_ride_before_write|tg_transport_ride_paid_price_lock|transport_ride_pni_sync|tg_transport_ride_payout_guard|tg_transport_ride_paid_charge_lock/);
  });
  it("every function revokes PUBLIC and anon; the sync is not callable by a signed-in login", () => {
    for (const f of ["appointment_tasks_enabled()", "appointment_task_home(uuid)", "appointment_task_overseer(uuid)",
                     "appointment_task_from_appointment()"]) {
      expect(body).toContain(`revoke all on function public.${f} from public, anon`);
    }
    expect(body).toContain("revoke all on function public.appointment_task_sync(uuid, boolean) from public, anon, authenticated;");
  });
  it("the version is later than the live ledger max at build time", () => {
    expect(path.basename(MIGRATION) > "20261209044500_resident_pharmacy.sql").toBe(true);
  });
  it("the rollback undoes the trigger, the functions, the index and the switch, and deletes no task", () => {
    expect(rollback).toContain("drop trigger if exists trg_appointment_overseer_tasks on public.resident_transportation;");
    expect(rollback).toContain("drop index if exists public.uq_task_appointment_pair_once;");
    expect(rollback).toContain("delete from public.overseer_rule where key = 'appointment_tasks_enabled';");
    expect(rollback).not.toMatch(/delete from public\.task\b|delete from public\.task_event\b/);
  });
});

describe("e-mail: both types are skipped by the reminder sweep", () => {
  it("they are in SKIP_SWEEP_TASK_TYPES, beside the two that were already there", () => {
    const line = sweep.split("\n").find((l) => l.startsWith("const SKIP_SWEEP_TASK_TYPES"));
    expect(line).toBeTruthy();
    for (const t of [...APPOINTMENT_TASK_TYPES, "past_due_timesheets", "birthday_heads_up"]) {
      expect(line).toContain(`"${t}"`);
    }
  });
  it("the sweep still skips a skipped type whole: no e-mail, no alert, no stamp", () => {
    expect(sweep).toContain("if (t.task_type && SKIP_SWEEP_TASK_TYPES.has(t.task_type)) { skipped++; continue; }");
  });
  it("a skipped type is left out before anything is counted", () => {
    expect(sweep.indexOf("SKIP_SWEEP_TASK_TYPES.has(t.task_type)")).toBeLessThan(sweep.indexOf("totals.set("));
  });
});

// ── the rolled-back proof ────────────────────────────────────────────────────
// The proof itself runs on a Postgres cluster, which a unit test cannot do. What is checked here is that the committed
// proof still covers each rule the owner asked to see, so the proof cannot quietly lose a case.
describe("the rolled-back proof covers each rule that was asked for", () => {
  const dir = path.join(ROOT, "supabase/tests/appointment_overseer_tasks");
  const proof = fs.readFileSync(path.join(dir, "01_live_rolled_back_proof.sql.in"), "utf8");

  it("always ends in RAISE EXCEPTION, so it can never leave anything behind", () => {
    expect(proof).toContain("raise exception E'APPOINTMENT TASK PROOF (always rolled back)");
    expect(proof).not.toMatch(/\bcommit\b/i);
    expect(proof).toContain("@@MIGRATION@@"); // the migration runs inside that same transaction
  });

  it("has a case for every rule in the request", () => {
    for (const rule of [
      "switch off: no task was created",          // switch off creates nothing
      "makes exactly two tasks",                   // the pair
      "still leave exactly two tasks",             // no duplicates on edit
      "refuses a second task of the same kind",    // enforced by a unique key
      "both due dates moved with the appointment", // reschedule
      "cancel closes the day-before task and leaves the day-after task open",
      "recording the appointment completed closes the day-after task",
      "a home with NO overseer makes no task",
      "a home with TWO overseers makes no task",
      "backfills nothing",
      "not one system_alert was written",          // no new e-mail burst
    ]) expect(proof).toContain(rule);
  });

  it("measures the weekend behaviour instead of assuming a rule", () => {
    expect(proof).toContain("puts get-ready on the SUNDAY (no weekend rule)");
    expect(proof).toContain("puts record-the-outcome on the SATURDAY");
  });

  it("checks the money tables are untouched", () => {
    for (const t of ["accounting_invoice", "accounting_payment", "contractor_payment", "check_register"])
      expect(proof).toContain(`public.${t}`);
  });

  it("is assembled by a script that refuses a migration holding its own quote tag", () => {
    const asm = fs.readFileSync(path.join(dir, "assemble.sh"), "utf8");
    expect(asm).toContain('assert "$mig$" not in m');
    expect(fs.existsSync(path.join(ROOT, "scripts/verify-appointment-overseer-tasks-sql.sh"))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, "docs/APPOINTMENT_OVERSEER_TASKS.md"))).toBe(true);
  });
});
