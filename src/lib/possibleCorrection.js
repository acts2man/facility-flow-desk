/**
 * Possible correction (task_type 'error_found'), Part B step 2: the pieces the
 * "Confirmed error" / "Not an error" screens are built from. PURE except the
 * three functions that take a client (`confirmCorrection`, `decideNotAnError`,
 * `copyAttachmentsForCorrection`, `notifyFixerOfCorrection`), which receive the
 * client / helpers as arguments so they can be unit-tested.
 *
 * Reporter-neutral by design (owner decisions, 2026-11-17):
 *   • the reporter is never told the outcome — every submit toast is the same;
 *   • nothing here reads the reporter's id, name or `error_made_by` into any
 *     text that reaches the person who fixes the error;
 *   • the fixer's alert / email point ONLY at the new correction task.
 *
 * The database side is migration 20261116235043_possible_correction_confirm_flow.sql
 * (confirm_possible_correction / decide_not_an_error). Nothing here changes it.
 */

import { TASK_ALERT_TYPES, createTaskAlert } from "./taskAlerts";

// ── Wording ─────────────────────────────────────────────────────────────────

/** The label on the fixer's card. The task is otherwise ordinary. */
export const CORRECTION_NEEDED_LABEL = "Correction needed";

/** `source_entity_type` the database stamps on the fixer's task. */
export const CORRECTION_SOURCE_TYPE = "error_found_report";

/** Pre-filled "Done when". Neutral, editable. */
export const DEFAULT_DONE_WHEN = "The correction described above is made and checked.";

/** The ONE thing the reporter is told when they submit, whatever happens next. */
export const SUBMIT_THANKS_TITLE = "Thank you for submitting this. We will review it.";

/** Shown in the dialog. Names typed into the report text are not removed. */
export const NAMES_IN_TEXT_HINT =
  "Names typed into the report text are not removed. Read the wording below and take out any name before you confirm.";

/** The warning when the chosen fixer can read the original report. */
export const FIXER_CAN_SEE_REPORT_WARNING =
  "This person can see the original report, including who submitted it.";

export const ALREADY_DECIDED_MESSAGE = "This report was already decided";

/** True for the fixer's task (the label goes on its card). */
export function isCorrectionNeededTask(task) {
  return !!task && task.source_entity_type === CORRECTION_SOURCE_TYPE;
}

/**
 * The note shown to the reporter after they submit, when routing had to fall
 * back. Only the "reporter is the only Operations holder" case is spelled out;
 * the reporter is never told anything about the outcome.
 *
 * @param {"requester"|"unassigned"|null} reason  from errorFoundRecipients
 * @returns {string|null}
 */
export function routingReasonMessage(reason) {
  if (reason === "requester") {
    return "You hold the operations role, so this went to the platform owner for review.";
  }
  // "unassigned" (nobody holds the role) is a configuration problem for admins,
  // not something to tell the reporter; the page banner and System Health show it.
  return null;
}

// ── Pre-fill (never reads the reporter or error_made_by) ───────────────────

/**
 * Editable starting text for the "Correction needed" task. Built ONLY from the
 * report's own wording — title, what was wrong, what it affected. It does not
 * read `assigned_to` (the reporter) or `error_made_by`.
 *
 * @returns {{title: string, description: string, acceptance: string}}
 */
export function correctionPrefill(report) {
  const title = String(report?.title || "").trim();
  const wrong = String(report?.error_what_wrong || "").trim();
  const affected = String(report?.error_what_affected || "").trim();
  const parts = [];
  if (wrong) parts.push(`What was wrong: ${wrong}`);
  if (affected) parts.push(`What it affected: ${affected}`);
  return {
    title: title ? `${CORRECTION_NEEDED_LABEL}: ${title}` : CORRECTION_NEEDED_LABEL,
    description: parts.join("\n"),
    acceptance: DEFAULT_DONE_WHEN,
  };
}

// ── Risk warning (warn, never refuse) ───────────────────────────────────────

/** Primary / additional roles that see every task (can_see_task is unchanged). */
export const SEES_ALL_TASKS_ROLES = ["executive_director", "app_manager", "home_director"];

/**
 * Should Operations be warned about the chosen fixer? True when the fixer is
 * the reporter, holds a role that sees all tasks, or is a platform admin.
 * Operations decides — this only returns the message.
 *
 * @param {object} p
 * @param {string|null} p.fixerId
 * @param {string|null} p.reporterId     the report's `assigned_to`
 * @param {string[]}    p.fixerRoles     every role the fixer holds (primary + additional)
 * @param {string|null} p.fixerPlatformRole  user_profile.role of the fixer
 * @returns {string|null}
 */
export function fixerRiskWarning({ fixerId, reporterId, fixerRoles = [], fixerPlatformRole = null }) {
  if (!fixerId) return null;
  const roles = (fixerRoles || []).map((r) => String(r || "").trim().toLowerCase());
  const seesAll =
    roles.some((r) => SEES_ALL_TASKS_ROLES.includes(r)) ||
    String(fixerPlatformRole || "").trim().toLowerCase() === "admin";
  if (fixerId === reporterId || seesAll) return FIXER_CAN_SEE_REPORT_WARNING;
  return null;
}

// ── Attachments: copy to a new folder under a neutral name ─────────────────

const EXT_RE = /\.([A-Za-z0-9]{1,8})$/;

/** The extension of a file name, lower-cased, or "". */
function extOf(name) {
  const m = EXT_RE.exec(String(name || ""));
  return m ? m[1].toLowerCase() : "";
}

/** "Attachment 1.png" — what the fixer sees. n is 1-based, max 99. */
export function neutralAttachmentName(n, originalName) {
  const ext = extOf(originalName);
  return `Attachment ${n}${ext ? `.${ext}` : ""}`;
}

/** The name the copy is uploaded under: "attachment-1.png". */
export function neutralUploadFileName(n, originalName) {
  const ext = extOf(originalName);
  return `attachment-${n}${ext ? `.${ext}` : ""}`;
}

/**
 * Copy each ticked attachment to a NEW folder under a neutral name and return
 * only the copies, as `{ name, url }`. No `uploaded_by`, no original name, no
 * original URL. Throws (so nothing is created) if any copy fails.
 *
 * @param {object} p
 * @param {Array<{name?:string,url:string}>} p.selected  the ticked report attachments
 * @param {(url:string)=>Promise<Blob>} p.fetchBlob
 * @param {(file:File, params:{primary_entity_id:string})=>Promise<{success:boolean,file_url?:string,error?:string}>} p.upload
 * @param {()=>string} p.newFolderId  a fresh uuid
 * @param {(blob:Blob, fileName:string)=>File} [p.makeFile]
 */
export async function copyAttachmentsForCorrection({ selected, fetchBlob, upload, newFolderId, makeFile }) {
  const list = Array.isArray(selected) ? selected : [];
  if (list.length > 20) throw new Error("At most 20 attachments can be copied.");
  const folder = newFolderId();
  const mk = makeFile || ((blob, fileName) => new File([blob], fileName, { type: blob.type }));
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    const n = i + 1;
    const src = list[i];
    if (!src?.url) throw new Error("An attachment has no file to copy.");
    const blob = await fetchBlob(src.url);
    const up = await upload(mk(blob, neutralUploadFileName(n, src.name || src.url)), { primary_entity_id: folder });
    if (!up?.success || !up.file_url) {
      throw new Error(`Attachment ${n} could not be copied${up?.error ? `: ${up.error}` : ""}.`);
    }
    out.push({ name: neutralAttachmentName(n, src.name || src.url), url: up.file_url });
  }
  return out;
}

// ── Database calls ──────────────────────────────────────────────────────────

/** True when the function said the report was already closed / not found. */
export function isAlreadyDecidedError(error) {
  if (!error) return false;
  const hint = String(error.hint || "");
  const msg = String(error.message || "");
  return hint === "already_decided" || /already closed/i.test(msg);
}

/**
 * Confirmed error → confirm_possible_correction. `uploaded_by` is never sent.
 * @returns {Promise<{ok:true,id:string}|{ok:false,alreadyDecided:true}>}
 */
export async function confirmCorrection(supabase, { reportId, title, description, doneWhen, fixerId, dueDate, priority, attachments }) {
  const { data, error } = await supabase.rpc("confirm_possible_correction", {
    p_report_id: reportId,
    p_title: title,
    p_description: description || null,
    p_acceptance_criteria: doneWhen,
    p_fixer_id: fixerId,
    p_due_date: dueDate,
    p_priority: priority || "normal",
    p_attachments: (attachments || []).map(({ name, url }) => ({ name, url })),
  });
  if (error) {
    if (isAlreadyDecidedError(error)) return { ok: false, alreadyDecided: true };
    throw new Error(error.message || "Could not confirm the correction.");
  }
  return { ok: true, id: data };
}

/** Not an error → decide_not_an_error. Creates nothing. */
export async function decideNotAnError(supabase, { reportId }) {
  const { error } = await supabase.rpc("decide_not_an_error", { p_report_id: reportId });
  if (error) {
    if (isAlreadyDecidedError(error)) return { ok: false, alreadyDecided: true };
    throw new Error(error.message || "Could not record the decision.");
  }
  return { ok: true };
}

// ── The fixer's notification ────────────────────────────────────────────────

/**
 * The task object handed to createTaskAlert. Built from the NEW correction
 * task's own fields only — never from the report, so its id (the alert's
 * source_entity_id, its action_url and the email link) is the correction
 * task's, and no report text can leak into the alert or the email.
 */
export function correctionTaskForAlert({ correctionTaskId, title, doneWhen, dueDate }) {
  return {
    id: correctionTaskId,
    title,
    acceptance_criteria: doneWhen,
    due_date: dueDate,
  };
}

/**
 * Alert + email to the fixer (task_assigned), best effort. Never throws: the
 * correction task already exists. `ok` is false when the alert could not be
 * written or the email did not go out — the caller shows a small toast.
 */
export async function notifyFixerOfCorrection(base44, { correctionTaskId, title, doneWhen, dueDate, fixerId, actorName }) {
  try {
    const alert = await createTaskAlert(base44, {
      task: correctionTaskForAlert({ correctionTaskId, title, doneWhen, dueDate }),
      alertType: TASK_ALERT_TYPES.ASSIGNED,
      severity: "info",
      assignedToUserId: fixerId,
      actorName,
      awaitEmail: true,
    });
    if (!alert) return { ok: false };
    return { ok: alert.email_sent !== false };
  } catch (e) {
    console.warn("[possibleCorrection] fixer notification failed (non-blocking)", e);
    return { ok: false };
  }
}
