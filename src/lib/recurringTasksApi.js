/**
 * Recurring Tasks management screen — every database call the page makes, in
 * one place. Each function throws the Supabase error unchanged; the page turns
 * it into a plain sentence with explainRecurringError().
 *
 * WHAT IS NOT HERE, ON PURPOSE
 * ----------------------------
 * • generate_recurring_tasks — NOT executable by `authenticated` in the
 *   database (checked on live 2026-11-19). The screen cannot create a
 *   recurring task, dry run or otherwise, and must never try.
 * • Anything that enables, disables or runs the daily cron job. `authenticated`
 *   has no privilege of any kind on cron.job, no function in the database calls
 *   cron.alter_job, and recurring_task_job_state() only SELECTs. Turning the
 *   job on stays a statement the owner runs by hand.
 * • recurring_task_reassign_open — it exists and is callable, and it moves and
 *   cancels real task rows. Left off this screen by owner decision 2026-11-19.
 * • The holidays table — editable by a manager in the database, but no editor
 *   on this screen by owner decision 2026-11-19.
 * recurringTasksManagement.test.js fails if any of those names appears here.
 *
 * Reads of recurring_task_template and the recurring_task_missed view go
 * straight to the table/view: both are RLS-gated on
 * public.can_manage_recurring_tasks(), so a non-manager gets zero rows even if
 * the screen were wrong about who may open it.
 */
import { supabase } from "@/lib/supabaseClient";

/** Columns the screen needs. Listed, not `*`, so a new column cannot surprise the form. */
export const TEMPLATE_COLUMNS = [
  "id",
  "title",
  "instructions",
  "recipient_kind",
  "recipient_user_id",
  "recipient_role",
  "include_backups",
  "mode",
  "cadence",
  "weekday",
  "month_day",
  "anchor_date",
  "create_work_days_before",
  "due_work_days",
  "due_rule",
  "non_work_day_rule",
  "start_date",
  "end_date",
  "reviewer_id",
  "task_department",
  "priority",
  "is_paused",
  "last_created_date",
  "updated_at",
  "updated_by",
].join(", ");

/** How many miss rows the panel reads at once. Bounded well under PostgREST's silent 1,000 cap. */
export const MISSES_PAGE_SIZE = 500;

function unwrap({ data, error }) {
  if (error) throw error;
  return data;
}

/** Every template, title order. RLS returns nothing to a non-manager. */
export async function fetchTemplates() {
  return (
    unwrap(
      await supabase.from("recurring_task_template").select(TEMPLATE_COLUMNS).order("title", { ascending: true }),
    ) || []
  );
}

/** Per-template recipients, next dates and miss counts — one round trip. */
export async function fetchOverview(nextCount = 5) {
  return unwrap(await supabase.rpc("recurring_task_overview", { p_next_count: nextCount })) || [];
}

/**
 * The daily job's live state, or null when the job is not registered.
 * Null and "off" are different things and the banner says which.
 */
export async function fetchJobState() {
  const rows = unwrap(await supabase.rpc("recurring_task_job_state")) || [];
  return rows[0] || null;
}

/** The next N creation/due dates for one template (used after a save, to re-read one row). */
export async function fetchNextDates(templateId, count = 5) {
  return (
    unwrap(
      await supabase.rpc("recurring_task_next_dates", { p_template_id: templateId, p_count: count }),
    ) || []
  );
}

/** Roles anyone holds today, for the role picker. */
export async function fetchRoleOptions() {
  const rows = unwrap(await supabase.rpc("recurring_task_role_options")) || [];
  return rows.map(r => r.role).filter(Boolean);
}

/** Active logins, for the person and reviewer pickers. */
export async function fetchPeople() {
  const rows =
    unwrap(
      await supabase
        .from("user_profile")
        .select("id, email, first_name, last_name, is_active")
        .eq("is_active", true)
        .order("first_name", { ascending: true }),
    ) || [];
  return rows.map(u => ({
    id: u.id,
    email: u.email,
    name: `${u.first_name || ""} ${u.last_name || ""}`.trim() || u.email || "Unknown",
  }));
}

/**
 * Misses, newest first. `kind` is kept on the row so the panel can show the
 * information-only kinds separately instead of counting them.
 */
export async function fetchMisses({ templateId = null, fromDate = null } = {}) {
  let q = supabase
    .from("recurring_task_missed")
    .select("task_date, kind, template_title, template_id, assignee_names, detail, recorded_at")
    .order("task_date", { ascending: false })
    .limit(MISSES_PAGE_SIZE);
  if (templateId) q = q.eq("template_id", templateId);
  if (fromDate) q = q.gte("task_date", fromDate);
  return unwrap(await q) || [];
}

/**
 * Pause or unpause ONE template.
 *
 * Exactly one column, scoped to exactly one id — nothing else is sent, so this
 * can never touch a second template. Pinned by recurringTasksManagement.test.js.
 * Unpausing does not start anything while the daily job is off; see
 * unpauseConfirmSentence() in src/lib/recurringTaskSchedule.js.
 */
export async function setTemplatePaused(templateId, isPaused) {
  if (!templateId) throw new Error("setTemplatePaused needs a template id");
  return unwrap(
    await supabase
      .from("recurring_task_template")
      .update({ is_paused: Boolean(isPaused) })
      .eq("id", templateId)
      .select("id, title, is_paused")
      .single(),
  );
}

/** Save an edited template. `row` comes from templateRowForSave() — template columns only. */
export async function updateTemplate(templateId, row) {
  if (!templateId) throw new Error("updateTemplate needs a template id");
  return unwrap(
    await supabase
      .from("recurring_task_template")
      .update(row)
      .eq("id", templateId)
      .select(TEMPLATE_COLUMNS)
      .single(),
  );
}

/** Create a template. It is created PAUSED, whatever the form says. */
export async function createTemplate(row) {
  return unwrap(
    await supabase
      .from("recurring_task_template")
      .insert({ ...row, is_paused: true })
      .select(TEMPLATE_COLUMNS)
      .single(),
  );
}

/**
 * A Supabase/Postgres error as one sentence for a person.
 *
 * A database refusal is shown as the database's own words where it has them
 * (the module raises readable sentences, not codes), so a rule change in SQL
 * reaches the screen without an edit here.
 */
export function explainRecurringError(error) {
  if (!error) return "";
  const code = error.code || "";
  const message = String(error.message || "").trim();
  if (code === "42501" || /permission denied|row-level security/i.test(message)) {
    return (
      message && !/row-level security/i.test(message)
        ? message
        : "Only an executive director or app manager can manage recurring tasks."
    );
  }
  if (code === "23505" || /duplicate key/i.test(message)) {
    return "That clashes with a template that already exists.";
  }
  if (code === "23514" || /violates check constraint/i.test(message)) {
    return `The database refused those settings: ${message}`;
  }
  return message || "Something went wrong. Nothing was saved.";
}
