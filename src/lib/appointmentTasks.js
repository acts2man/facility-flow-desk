// The two appointment tasks for the Administrator Overseer — the rules, in one place.
//
// Owner rule (Troy, 2026-12-10): every resident appointment in the CRM makes two tasks for the overseer of that
// resident's home — "Get ready for the appointment" the calendar day BEFORE, and "Mark the appointment completed or
// canceled" the calendar day AFTER.
//
// The DATABASE decides everything: supabase/migrations/20261212120300_appointment_overseer_tasks.sql holds the whole
// engine (the switch, which home, which overseer, both due dates, the reschedule / cancel / complete behaviour).
// Nothing here writes. This module exists so the rules have a name on the client side and so
// src/lib/__tests__/appointmentTasks.test.js can pin them against the migration's own text.
//
// There is no screen in this pull request: the tasks appear in her ordinary task queue. No e-mail is sent — both types
// are in task-reminder-sweep's SKIP_SWEEP_TASK_TYPES, and the engine writes no system_alert.
import { CARE_HOME_REPORT_EXCLUDED_HOME_NUMBERS } from "@/lib/careHomeReportControls";

/** task.task_type of the day-before task. */
export const APPOINTMENT_PREP_TASK_TYPE = "appointment_prep";
/** task.task_type of the day-after task. */
export const APPOINTMENT_FOLLOWUP_TASK_TYPE = "appointment_followup";
/** Both, in the order the pair is made. */
export const APPOINTMENT_TASK_TYPES = [APPOINTMENT_PREP_TASK_TYPE, APPOINTMENT_FOLLOWUP_TASK_TYPE];

/** task.source_entity_type on both tasks; task.source_entity_id is the resident_transportation row's own id. */
export const APPOINTMENT_TASK_SOURCE_ENTITY_TYPE = "resident_appointment";

/** The overseer_rule key that turns the engine on. Seeded false; only the owner can change it. */
export const APPOINTMENT_TASKS_SWITCH_KEY = "appointment_tasks_enabled";

/**
 * Home numbers an appointment task is never made for — the pilot test home. Reuses the Care Home Reports list rather
 * than restating it, so there is one answer to "which home is the tester".
 */
export const APPOINTMENT_TASK_EXCLUDED_HOME_NUMBERS = CARE_HOME_REPORT_EXCLUDED_HOME_NUMBERS;

/** True for one of the two appointment task types. */
export function isAppointmentTaskType(taskType) {
  return APPOINTMENT_TASK_TYPES.includes(String(taskType ?? ""));
}

function shiftDays(appointmentDate, days) {
  const s = String(appointmentDate ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const t = Date.parse(`${s}T00:00:00Z`);
  if (Number.isNaN(t)) return null;
  return new Date(t + days * 86400000).toISOString().slice(0, 10);
}

/**
 * Due date of the day-before task: the LITERAL calendar day before the appointment, Pacific.
 *
 * There is no weekend and no holiday rule, because the owner has not given one — a Monday appointment puts this on
 * Sunday. (Compare past_due_task_due_date, which does shift to the next work day; that was an explicit owner decision
 * for a different task and is deliberately not reused.)
 *
 * @param {string} appointmentDate 'YYYY-MM-DD' (resident_transportation.appointment_date)
 * @returns {string|null} 'YYYY-MM-DD', or null when the date is missing or unparseable
 */
export function appointmentPrepDueDate(appointmentDate) {
  return shiftDays(appointmentDate, -1);
}

/**
 * Due date of the day-after task: the LITERAL calendar day after the appointment, Pacific. No weekend rule — a Friday
 * appointment puts this on Saturday.
 *
 * @param {string} appointmentDate 'YYYY-MM-DD'
 * @returns {string|null} 'YYYY-MM-DD', or null when the date is missing or unparseable
 */
export function appointmentFollowupDueDate(appointmentDate) {
  return shiftDays(appointmentDate, 1);
}

/** Both due dates for one appointment date, keyed by task type. */
export function appointmentTaskDueDates(appointmentDate) {
  return {
    [APPOINTMENT_PREP_TASK_TYPE]: appointmentPrepDueDate(appointmentDate),
    [APPOINTMENT_FOLLOWUP_TASK_TYPE]: appointmentFollowupDueDate(appointmentDate),
  };
}

/**
 * Whether a due date falls on a Saturday or Sunday. Nothing acts on this — it exists so the weekend question can be
 * measured and reported rather than guessed at.
 *
 * @param {string} date 'YYYY-MM-DD'
 */
export function isWeekend(date) {
  const s = String(date ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`).getUTCDay();
  return d === 0 || d === 6;
}

/**
 * What the engine does with an appointment's pair of tasks, given the appointment's status. Mirrors
 * appointment_task_sync; the database is what actually decides.
 *
 * - 'scheduled' (or anything that is not cancelled/completed): both tasks open on their dates.
 * - 'cancelled': the day-before task is closed; the day-after task STAYS OPEN so she records what happened.
 * - 'completed': the day-after task is closed as approved; the day-before task is left exactly as it is — if she never
 *   marked it done it stays open and counts in the overseer accountability report.
 *
 * @param {string} appointmentStatus resident_transportation.status
 * @returns {{appointment_prep: 'open'|'closed', appointment_followup: 'open'|'closed'}}
 */
export function appointmentTaskStates(appointmentStatus) {
  const s = String(appointmentStatus ?? "").trim();
  return {
    [APPOINTMENT_PREP_TASK_TYPE]: s === "cancelled" ? "closed" : "open",
    [APPOINTMENT_FOLLOWUP_TASK_TYPE]: s === "completed" ? "closed" : "open",
  };
}
