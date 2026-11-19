/**
 * Recurring task templates — the schedule in plain words, the form's options,
 * and the rules the form must not let someone break.
 *
 * PURE: no React, no data layer, no dates read from the clock. Everything here
 * is node-testable and pinned by src/lib/__tests__/recurringTasksManagement.test.js.
 *
 * WHAT THIS FILE IS NOT
 * ---------------------
 * It does NOT work out when a template occurs. Occurrence dates come from the
 * database (public.recurring_task_next_dates, which asks the generator's own
 * recurring_task_creates_on / recurring_task_due_date), so there is never a
 * second copy of the cadence rules to drift. This file only DESCRIBES a
 * template and validates a draft before it is saved.
 *
 * The CHECK constraints it mirrors all live in
 * supabase/migrations/20261117180100_recurring_tasks.sql and
 * supabase/migrations/20261118044356_recurring_tasks_payout_templates.sql:
 *   recurring_task_template_cadence_check          cadence is one of five
 *   recurring_task_template_cadence_fields_check   which of weekday /
 *                                                  month_day / anchor_date
 *                                                  each cadence needs
 *   recurring_task_template_recipient_check        person XOR role
 *   recurring_task_template_due_days_check         end_of_week => due_work_days 0
 *   recurring_task_template_cadence_due_rule_check work_day => NOT end_of_week
 *   recurring_task_template_create_before_range    0..10
 *   recurring_task_template_end_check              end_date >= start_date
 * The database is the gate; this is so the form refuses first, with a sentence
 * instead of a constraint name.
 */

/** Monday..Friday as the database stores them (isodow 1..5). */
export const WEEKDAYS = [
  { value: 1, label: "Monday", short: "Mon" },
  { value: 2, label: "Tuesday", short: "Tue" },
  { value: 3, label: "Wednesday", short: "Wed" },
  { value: 4, label: "Thursday", short: "Thu" },
  { value: 5, label: "Friday", short: "Fri" },
];

export const CADENCES = [
  { value: "work_day", label: "Every work day" },
  { value: "weekly", label: "Weekly, on a weekday" },
  { value: "every_other_week", label: "Every other week, on a weekday" },
  { value: "monthly_first_work_day", label: "The first work day of the month" },
  { value: "monthly_day", label: "A day of the month" },
];

export const NON_WORK_DAY_RULES = [
  { value: "next", label: "Move to the next work day" },
  { value: "previous", label: "Move to the business day before" },
];

export const DUE_RULES = [
  { value: "work_days", label: "A number of work days after it is created" },
  { value: "end_of_week", label: "The last work day of that week" },
];

export const MODES = [
  { value: "shared", label: "Shared — the first person to finish closes it for everyone" },
  { value: "each", label: "Each — everyone finishes their own copy" },
];

export const PRIORITIES = [
  { value: "low", label: "Low" },
  { value: "normal", label: "Normal" },
  { value: "high", label: "High" },
];

/**
 * task_department: it sets task.department on each copy, which on a RECURRING
 * copy is a LABEL ONLY. It puts a department chip on the task card and makes
 * the Reassign button read "Redirect to someone else". It does NOT affect who
 * gets the task — the recipient always comes from this template — so unlike an
 * ordinary department task (src/lib/taskDepartments.js, where the department
 * picks the default assignee) setting it here routes nothing.
 */
export const TASK_DEPARTMENTS = [
  { value: "", label: "No department label" },
  { value: "resident_services", label: "Resident Services" },
  { value: "accounting", label: "Accounting" },
  { value: "office", label: "Office" },
];

export const TASK_DEPARTMENT_NOTE =
  "Label only: it shows a department chip on the task card. It does not change who gets the task — " +
  "the recipient always comes from this template.";

/** The cadences that have a non-work-day rule the owner can choose. */
export const RULE_CHOICE_CADENCES = new Set(["weekly", "every_other_week", "monthly_day"]);

/** Labels for the `reason` recurring_task_recipients() returns. */
export const RECIPIENT_REASONS = {
  "named person": "Named person",
  "main role": "Main role",
  "backup (additional role)": "Backup",
  "fallback (no active recipient)": "Fallback — nobody holds this role",
};

export function recipientReasonLabel(reason) {
  return RECIPIENT_REASONS[reason] || reason || "";
}

/** Labels for recurring_task_miss.kind. Only 'not_completed' is a real miss. */
export const MISS_KINDS = {
  not_completed: { label: "Missed", counted: true },
  skipped_day: { label: "Skipped day (information)", counted: false },
  merged_holiday: { label: "Merged by a holiday (information)", counted: false },
};

export function missKindLabel(kind) {
  return MISS_KINDS[kind]?.label || kind || "";
}

export function isCountedMiss(kind) {
  return MISS_KINDS[kind]?.counted === true;
}

function weekdayLabel(weekday) {
  return WEEKDAYS.find(d => d.value === Number(weekday))?.label || "(no weekday)";
}

const ORDINAL_SPECIALS = { 1: "1st", 2: "2nd", 3: "3rd", 21: "21st", 22: "22nd", 23: "23rd", 31: "31st" };

export function ordinal(n) {
  const v = Number(n);
  if (!Number.isInteger(v) || v < 1) return String(n ?? "");
  return ORDINAL_SPECIALS[v] || `${v}th`;
}

/** "4 Dec 2026" — stable, locale-free, for a plain `YYYY-MM-DD` string. */
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function formatDateWords(value) {
  const text = String(value ?? "").slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return "";
  const month = MONTHS[Number(m[2]) - 1];
  if (!month) return "";
  return `${Number(m[3])} ${month} ${m[1]}`;
}

/** The "when it is created" half of the sentence. */
export function cadenceWords(t = {}) {
  switch (t.cadence) {
    case "work_day":
      return "Every work day";
    case "weekly":
      return `Every ${weekdayLabel(t.weekday)}`;
    case "every_other_week":
      return `Every other ${weekdayLabel(t.weekday)}${
        t.anchor_date ? `, starting ${formatDateWords(t.anchor_date)}` : ""
      }`;
    case "monthly_first_work_day":
      return "The first work day of the month";
    case "monthly_day":
      return `The ${ordinal(t.month_day)} of the month`;
    default:
      return "(no schedule set)";
  }
}

/** The "if that is not a work day" half. Daily templates have no choice to make. */
export function nonWorkDayWords(t = {}) {
  if (!RULE_CHOICE_CADENCES.has(t.cadence)) return "";
  return t.non_work_day_rule === "previous"
    ? "moved to the business day before when that is not a work day"
    : "moved to the next work day when that is not a work day";
}

/** The "due" half. */
export function dueWords(t = {}) {
  if (t.due_rule === "end_of_week") return "due the last work day of that week";
  const days = Number(t.due_work_days || 0);
  if (days === 0) return "due the same day";
  return `due ${days} work day${days === 1 ? "" : "s"} after it is created`;
}

/** The "created N work days early" half, when it is set. */
export function createEarlyWords(t = {}) {
  const n = Number(t.create_work_days_before || 0);
  if (!n) return "";
  return `created ${n} work day${n === 1 ? "" : "s"} before that date`;
}

/**
 * The whole schedule as one sentence, e.g.
 *   "Every work day, due the same day"
 *   "Every other Friday, starting 4 Dec 2026, moved to the business day before
 *    when that is not a work day, created 4 work days before that date, due 2
 *    work days after it is created"
 *   "The 20th of the month, moved to the business day before when that is not a
 *    work day, created 3 work days before that date, due 2 work days after it
 *    is created, from 18 Nov 2026"
 */
export function scheduleSentence(t = {}) {
  const parts = [cadenceWords(t), nonWorkDayWords(t), createEarlyWords(t), dueWords(t)].filter(Boolean);
  let sentence = parts.join(", ");
  const from = formatDateWords(t.start_date);
  const until = formatDateWords(t.end_date);
  if (from) sentence += `, from ${from}`;
  if (until) sentence += ` until ${until}`;
  return sentence;
}

/** "Paused" / "On" — the template's own switch, which is not the job's switch. */
export function pausedLabel(t = {}) {
  return t.is_paused ? "Paused" : "On";
}

/**
 * Shown before saving a change to an every-other-week template's anchor date.
 * A WARNING, never a block (owner decision 2026-11-19): the anchor is the first
 * scheduled date and every later date is anchor + 14 days, so moving it shifts
 * the whole series, not just the next one.
 */
export function anchorChangeWarning(oldAnchor, newAnchor) {
  if (!oldAnchor || !newAnchor || oldAnchor === newAnchor) return null;
  return (
    `This moves the whole series, not just the next date. Every date is counted in 14-day steps from the ` +
    `start date, so changing it from ${formatDateWords(oldAnchor)} to ${formatDateWords(newAnchor)} moves ` +
    `every future date. Check the next dates after saving.`
  );
}

/** True when this draft needs the anchor-change warning (cadence + a real change). */
export function needsAnchorWarning(before = {}, after = {}) {
  return (
    after.cadence === "every_other_week" &&
    before.cadence === "every_other_week" &&
    Boolean(before.anchor_date) &&
    Boolean(after.anchor_date) &&
    before.anchor_date !== after.anchor_date
  );
}

/** isodow of a `YYYY-MM-DD` string, 1 = Monday .. 7 = Sunday. Null when unparseable. */
export function isoWeekday(value) {
  const text = String(value ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const d = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  return d.getUTCDay() === 0 ? 7 : d.getUTCDay();
}

/**
 * Every reason this draft cannot be saved, in plain words, as an array (empty
 * = fine). Mirrors the table's CHECK constraints so the form refuses first.
 */
export function validateTemplateDraft(draft = {}) {
  const errors = [];
  const title = String(draft.title ?? "").trim();
  const instructions = String(draft.instructions ?? "").trim();

  if (!title) errors.push("Give it a title.");
  else if (title.length > 200) errors.push("The title is longer than 200 characters.");

  if (!instructions) errors.push("Say what has to be done (the instructions become the task's “Done when”).");
  else if (instructions.length > 4000) errors.push("The instructions are longer than 4000 characters.");

  if (draft.recipient_kind === "person") {
    if (!draft.recipient_user_id) errors.push("Choose the person who receives it.");
  } else if (draft.recipient_kind === "role") {
    if (!String(draft.recipient_role ?? "").trim()) errors.push("Choose the role that receives it.");
  } else {
    errors.push("Choose whether it goes to a person or to a role.");
  }

  const cadence = draft.cadence;
  if (!CADENCES.some(c => c.value === cadence)) {
    errors.push("Choose a schedule.");
  } else {
    if (cadence === "weekly" || cadence === "every_other_week") {
      const wd = Number(draft.weekday);
      if (!Number.isInteger(wd) || wd < 1 || wd > 5) errors.push("Choose a weekday, Monday to Friday.");
    }
    if (cadence === "every_other_week") {
      if (!draft.anchor_date) {
        errors.push("Choose the first date of the series.");
      } else {
        const wd = Number(draft.weekday);
        const anchorDow = isoWeekday(draft.anchor_date);
        if (anchorDow && Number.isInteger(wd) && anchorDow !== wd) {
          errors.push(
            `The first date (${formatDateWords(draft.anchor_date)}) is a ${
              WEEKDAYS.find(d => d.value === anchorDow)?.label || "weekend day"
            }, but the schedule says ${weekdayLabel(wd)}. They have to match.`,
          );
        }
      }
    }
    if (cadence === "monthly_day") {
      const md = Number(draft.month_day);
      if (!Number.isInteger(md) || md < 1 || md > 31) errors.push("Choose a day of the month, 1 to 31.");
    }
  }

  if (!DUE_RULES.some(r => r.value === draft.due_rule)) {
    errors.push("Choose when it is due.");
  } else {
    if (draft.due_rule === "end_of_week" && cadence === "work_day") {
      errors.push("A template that runs every work day cannot be due at the end of the week.");
    }
    if (draft.due_rule === "end_of_week" && Number(draft.due_work_days || 0) !== 0) {
      errors.push("“The last work day of that week” does not take a number of work days.");
    }
    if (draft.due_rule === "work_days") {
      const dd = Number(draft.due_work_days ?? 0);
      if (!Number.isInteger(dd) || dd < 0 || dd > 30) errors.push("Due work days has to be a whole number from 0 to 30.");
    }
  }

  const before = Number(draft.create_work_days_before ?? 0);
  if (!Number.isInteger(before) || before < 0 || before > 10) {
    errors.push("“Created early” has to be a whole number of work days from 0 to 10.");
  }

  if (!draft.start_date) errors.push("Choose a start date.");
  if (draft.start_date && draft.end_date && draft.end_date < draft.start_date) {
    errors.push("The end date is before the start date.");
  }

  if (!MODES.some(m => m.value === draft.mode)) errors.push("Choose shared or each.");
  if (!PRIORITIES.some(p => p.value === draft.priority)) errors.push("Choose a priority.");

  return errors;
}

/**
 * The exact row to send to Supabase for a draft: only the template's own
 * columns, with the fields the chosen cadence must leave NULL actually set to
 * null (the cadence_fields CHECK refuses a leftover weekday on a monthly
 * template, which is easy to leave behind when someone changes the cadence in
 * the form).
 *
 * created_at / created_by / updated_at / updated_by / last_created_date are
 * NEVER sent: trg_recurring_task_template_stamp writes them server-side and
 * ignores a client value for last_created_date.
 */
export function templateRowForSave(draft = {}) {
  const cadence = draft.cadence;
  const byRole = draft.recipient_kind === "role";
  const dueRule = draft.due_rule === "end_of_week" ? "end_of_week" : "work_days";
  return {
    title: String(draft.title ?? "").trim(),
    instructions: String(draft.instructions ?? "").trim(),
    recipient_kind: draft.recipient_kind,
    recipient_user_id: byRole ? null : draft.recipient_user_id || null,
    recipient_role: byRole ? String(draft.recipient_role ?? "").trim() || null : null,
    include_backups: byRole ? draft.include_backups !== false : true,
    mode: draft.mode,
    cadence,
    weekday: cadence === "weekly" || cadence === "every_other_week" ? Number(draft.weekday) : null,
    month_day: cadence === "monthly_day" ? Number(draft.month_day) : null,
    anchor_date: cadence === "every_other_week" ? draft.anchor_date || null : null,
    non_work_day_rule: RULE_CHOICE_CADENCES.has(cadence)
      ? draft.non_work_day_rule === "previous"
        ? "previous"
        : "next"
      : "next",
    due_rule: dueRule,
    due_work_days: dueRule === "end_of_week" ? 0 : Number(draft.due_work_days ?? 0),
    create_work_days_before: Number(draft.create_work_days_before ?? 0),
    start_date: draft.start_date || null,
    end_date: draft.end_date || null,
    reviewer_id: draft.reviewer_id || null,
    task_department: String(draft.task_department ?? "").trim() || null,
    priority: draft.priority,
  };
}

/** A blank draft for the "New template" form. `today` is passed in, never read from the clock. */
export function blankDraft(today) {
  return {
    title: "",
    instructions: "",
    recipient_kind: "person",
    recipient_user_id: null,
    recipient_role: null,
    include_backups: true,
    mode: "shared",
    cadence: "work_day",
    weekday: null,
    month_day: null,
    anchor_date: null,
    non_work_day_rule: "next",
    due_rule: "work_days",
    due_work_days: 0,
    create_work_days_before: 0,
    start_date: today || null,
    end_date: null,
    reviewer_id: null,
    task_department: "",
    priority: "normal",
  };
}

/** An existing row turned into a form draft (the inverse of templateRowForSave). */
export function draftFromTemplate(t = {}) {
  return {
    title: t.title ?? "",
    instructions: t.instructions ?? "",
    recipient_kind: t.recipient_kind ?? "person",
    recipient_user_id: t.recipient_user_id ?? null,
    recipient_role: t.recipient_role ?? null,
    include_backups: t.include_backups !== false,
    mode: t.mode ?? "shared",
    cadence: t.cadence ?? "work_day",
    weekday: t.weekday ?? null,
    month_day: t.month_day ?? null,
    anchor_date: t.anchor_date ?? null,
    non_work_day_rule: t.non_work_day_rule ?? "next",
    due_rule: t.due_rule ?? "work_days",
    due_work_days: t.due_work_days ?? 0,
    create_work_days_before: t.create_work_days_before ?? 0,
    start_date: t.start_date ?? null,
    end_date: t.end_date ?? null,
    reviewer_id: t.reviewer_id ?? null,
    task_department: t.task_department ?? "",
    priority: t.priority ?? "normal",
  };
}

/**
 * What the Unpause dialog says. It is deliberately blunt: unpausing a template
 * prepares it and starts nothing, because the only thing that reads is_paused
 * is the generator, and the only thing that runs the generator is the daily
 * cron job — which this screen cannot reach (see
 * public.recurring_task_job_state, read only, and the migration header).
 */
export function unpauseConfirmSentence(title, jobActive) {
  const head = `Turn on “${title}”?`;
  return jobActive
    ? `${head} The daily job is ON, so this template will start creating tasks on its next scheduled date.`
    : `${head} This prepares the template and starts nothing: the daily job is OFF, so no task is created ` +
        `until someone turns the job on in the database. This screen cannot turn the job on.`;
}

/** The banner's wording for whatever recurring_task_job_state() returned. */
export function jobStateSentence(state) {
  if (!state) {
    return "The daily job is NOT REGISTERED. Nothing is created automatically, whatever a template says.";
  }
  if (state.active) {
    return "The daily job is ON. Templates that are not paused create tasks on their scheduled dates.";
  }
  return (
    "The daily job is OFF. Nothing is created automatically. Unpausing a template prepares it; it does not start it."
  );
}
