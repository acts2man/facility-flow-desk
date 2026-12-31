// Ask AI: the person's OWN tasks. PURE helpers; nothing here saves anything.
// Only plain, hand-made tasks (no approval, payment, licensing, legal, recurring or system task) assigned to the person, so
// nothing that approves or pays money, and nothing that needs a photo, form or approval first, can go through chat.
import { isDateString } from "./askAiActions.ts";

export type TaskRow = {
  id: string; title: string; due_date: string | null; status: string; task_type: string | null; source: string | null;
  assigned_to: string | null; reviewer_id: string | null; approval_category?: string | null; approval_amount?: number | null;
  source_entity_type?: string | null; source_entity_id?: string | null;
};
export const OPEN_TASK_STATUSES = ["pending", "rework"];

/** The one test every task action uses. */
export function isPlainOwnTask(t: TaskRow | null | undefined, userId: string): boolean {
  if (!t || !userId) return false;
  const type = t.task_type || "task";
  return type === "task" && (t.source ?? "manual") === "manual" && t.assigned_to === userId && OPEN_TASK_STATUSES.includes(t.status)
    && !t.approval_category && (t.approval_amount == null) && !t.source_entity_type && !t.source_entity_id;
}

const fmt = (d: string | null) => (d ? `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}` : "no due date");

export function pickTask(rows: TaskRow[], userId: string): { status: "one"; task: TaskRow } | { status: "many"; options: TaskRow[] } | { status: "none" } {
  const ok = rows.filter((t) => isPlainOwnTask(t, userId));
  if (ok.length === 0) return { status: "none" };
  if (ok.length === 1) return { status: "one", task: ok[0] };
  return { status: "many", options: ok };
}

export function buildTaskAddProposal(input: any, today: string): { error: string } | { proposal: any } {
  const title = String(input?.title ?? "").trim().slice(0, 200);
  if (!title) return { error: "I need to know what the task or reminder is." };
  const due = input?.due_date;
  if (!isDateString(due)) return { error: "I need the date it is due." };
  if (due < today) return { error: "That date is in the past. Ask which date they meant." };
  const criteria = String(input?.done_when ?? "").trim().slice(0, 300) || "Done when it has been taken care of.";
  return {
    proposal: {
      type: "proposal", action: "task_add_self", heading: "Add this to your tasks?",
      lines: [`Task: ${title}`, `Due: ${fmt(due)}`, `Done when: ${criteria}`, "For: you (nobody else is assigned or notified)"],
      args: { title, due_date: due, acceptance_criteria: criteria },
      audit: { title: title.slice(0, 80), due_date: due },
    },
  };
}

export function buildTaskNoteProposal(task: TaskRow, text: unknown): { error: string } | { proposal: any } {
  const body = String(text ?? "").trim().slice(0, 2000);
  if (!body) return { error: "I need the note text." };
  return {
    proposal: {
      type: "proposal", action: "task_add_note", heading: "Add this note to the task?",
      lines: [`Task: ${task.title} (due ${fmt(task.due_date)})`, `Note: ${body}`],
      args: { task_id: task.id, body },
      audit: { task: task.id },
    },
  };
}

export function buildTaskDoneProposal(task: TaskRow, userId: string): { error: string } | { proposal: any } {
  if (task.reviewer_id && task.reviewer_id !== userId) return { error: "This task goes to a reviewer, so it has to be submitted from the Tasks page. Offer to open it." };
  return {
    proposal: {
      type: "proposal", action: "task_mark_done", heading: "Mark this task done?",
      lines: [`Task: ${task.title} (due ${fmt(task.due_date)})`, "This closes it, the same as Mark done on the Tasks page."],
      args: { task_id: task.id },
      audit: { task: task.id },
    },
  };
}

export function buildTaskExtensionProposal(task: TaskRow, input: any, isOverseer: boolean): { error: string } | { proposal: any } {
  if (!isOverseer) return { error: "Asking for more time through the Tasks page is for Administrator Overseers. Offer to open the Tasks page." };
  if (!task.due_date) return { error: "That task has no due date to move." };
  const nd = input?.new_due_date;
  if (!isDateString(nd) || nd <= task.due_date) return { error: "I need a new due date that is later than the current one." };
  const reason = String(input?.reason ?? "").trim();
  if (reason.length < 20) return { error: "I need a reason, at least 20 characters (a full sentence on why more time is needed)." };
  if (reason.length > 500) return { error: "The reason is too long. Keep it under 500 characters." };
  return {
    proposal: {
      type: "proposal", action: "task_extension", heading: "Ask for more time?",
      lines: [`Task: ${task.title}`, `Due now: ${fmt(task.due_date)}`, `New date asked: ${fmt(nd)}`, `Reason: ${reason}`,
        "Your first extension of up to 7 days applies at once. Anything else goes to your approvers, and the date only moves if they approve."],
      args: { task_id: task.id, new_due_date: nd, reason },
      audit: { task: task.id, from: task.due_date, to: nd },
    },
  };
}
