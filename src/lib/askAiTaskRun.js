// Runs a CONFIRMED Ask AI task action as the signed-in person, with the same writes the Tasks page makes.
// Only the person's own plain hand-made tasks (no approval, payment, licensing, legal, recurring or system task), re-checked here
// against the live row, so nothing that approves or pays money and nothing that needs a photo, form or approval can close from chat.
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { createTaskAlert, resolveTaskAlerts, writeTaskEvent, TASK_ALERT_TYPES } from "@/lib/taskAlerts";
import { postTaskComment } from "@/lib/taskComments";
import { CLEAR_SNOOZE } from "@/lib/taskSnooze";
import { submitExtensionRequest } from "@/lib/taskExtensionsApi";

const OPEN = ["pending", "rework"];

export function isPlainOwnTask(t, userId) {
  if (!t || !userId) return false;
  return (t.task_type || "task") === "task" && (t.source ?? "manual") === "manual" && t.assigned_to === userId && OPEN.includes(t.status)
    && !t.approval_category && t.approval_amount == null && !t.source_entity_type && !t.source_entity_id;
}

async function me() {
  const { data } = await supabase.auth.getUser();
  const u = data?.user;
  if (!u?.id) throw new Error("You need to be signed in.");
  return { id: u.id, email: u.email || null, name: u.user_metadata?.full_name || u.email || "Unknown" };
}

async function ownTask(taskId, userId) {
  const rows = (await base44.entities.Task.filter({ id: taskId })) || [];
  const t = rows[0];
  if (!isPlainOwnTask(t, userId)) throw new Error("That task is no longer one I can change from here. Use the Tasks page.");
  return t;
}

export async function runTaskAdd(args) {
  const user = await me();
  const title = String(args?.title || "").trim();
  if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(args?.due_date || "")) throw new Error("That task is not complete.");
  const created = await base44.entities.Task.create({
    title,
    description: null,
    acceptance_criteria: String(args?.acceptance_criteria || "").trim() || "Done when it has been taken care of.",
    assigned_to: user.id,
    assigned_by: user.id,
    department: null,
    reviewer_id: null,
    priority: "normal",
    due_date: args.due_date,
    resident_id: null,
    facility_id: null,
    status: "pending",
    source: "manual",
  });
  await createTaskAlert(base44, { task: created, alertType: TASK_ALERT_TYPES.ASSIGNED, severity: "info", assignedToUserId: user.id, actorName: user.name });
  await writeTaskEvent(base44, { taskId: created.id, event: "created", toStatus: "pending", actorId: user.id, detail: "added through Ask AI" });
  return created;
}

export async function runTaskNote(args) {
  const user = await me();
  const task = await ownTask(args?.task_id, user.id);
  return await postTaskComment(base44, { task, body: args?.body, author: { id: user.id }, authorName: user.name });
}

export async function runTaskDone(args) {
  const user = await me();
  const task = await ownTask(args?.task_id, user.id);
  if (task.reviewer_id && task.reviewer_id !== user.id) throw new Error("This task goes to a reviewer. Submit it from the Tasks page.");
  const nowIso = new Date().toISOString();
  const firstSubmit = task.first_submitted_at ? {} : { first_submitted_at: nowIso };
  const selfReview = !!task.reviewer_id;
  await base44.entities.Task.update(task.id, {
    status: "approved",
    ...(selfReview ? { submitted_at: nowIso } : {}),
    reviewed_at: nowIso,
    closed_at: nowIso,
    last_activity_at: nowIso,
    ...firstSubmit,
    ...CLEAR_SNOOZE,
  });
  const who = selfReview ? `self-closed (assignee is the reviewer) by ${user.name}, through Ask AI` : "self-closed (no reviewer), through Ask AI";
  await writeTaskEvent(base44, { taskId: task.id, event: "submitted", fromStatus: task.status, toStatus: "approved", actorId: user.id, detail: who });
  await writeTaskEvent(base44, { taskId: task.id, event: "approved", fromStatus: task.status, toStatus: "approved", actorId: user.id, detail: who });
  await resolveTaskAlerts(base44, task.id, { resolvedBy: user.email });
  return task;
}

export async function runTaskExtension(args) {
  const user = await me();
  const task = await ownTask(args?.task_id, user.id);
  const res = await submitExtensionRequest({ taskId: task.id, newDueDate: args?.new_due_date, reason: args?.reason });
  return { id: task.id, result: res };
}
