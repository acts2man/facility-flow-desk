// Runs a confirmed Ask AI proposal AS THE SIGNED-IN PERSON, through the same database function the screen uses.
// Nothing here runs unless the person pressed Confirm on the card.
import { supabase } from "@/lib/supabaseClient";
import { calendarEntrySave, calendarEntryCancel } from "@/lib/calendarApi";
import { runAppointmentAdd } from "@/lib/askAiAppointmentRun";
import { runComplianceDate } from "@/lib/askAiComplianceRun";
import { runTaskAdd, runTaskNote, runTaskDone, runTaskExtension } from "@/lib/askAiTaskRun";

export const RUNNABLE_ACTIONS = ["calendar_event_add", "resident_appointment_add", "resident_compliance_date", "task_add_self", "task_add_note", "task_mark_done", "task_extension", "calendar_event_cancel", "calendar_event_move"];

async function audit(action, entityType, entityId, detail) {
  const { error } = await supabase.rpc("ai_assistant_audit", {
    p_action: action, p_entity_type: entityType, p_entity_id: entityId, p_detail: detail,
  });
  return !error;
}

/** Returns { ok, message }. Throws nothing: a refusal comes back as a plain sentence. */
export async function runProposal(proposal) {
  if (!proposal || !RUNNABLE_ACTIONS.includes(proposal.action)) return { ok: false, message: "I can't do that from here." };
  try {
    if (proposal.action === "calendar_event_add") {
      const res = await calendarEntrySave(proposal.args);
      const logged = await audit("calendar_event_add", "calendar_entry", res?.entry_id || "", proposal.audit || null);
      return { ok: true, message: "Done. It's on your calendar." + (res?.invited ? " I sent the request to join." : "") + (logged ? "" : " (I could not write the audit note.)") };
    }
    if (proposal.action === "calendar_event_cancel") {
      await calendarEntryCancel(proposal.args.id, proposal.args.reason);
      const logged = await audit("calendar_event_cancel", "calendar_entry", proposal.args.id, proposal.audit || null);
      return { ok: true, message: "Done. It's off your calendar." + (logged ? "" : " (I could not write the audit note.)") };
    }
    if (proposal.action === "calendar_event_move") {
      const res = await calendarEntrySave(proposal.args);
      if (res && res.ok === false) throw new Error(res.error || "That did not work.");
      const logged = await audit("calendar_event_move", "calendar_entry", proposal.args.p_id, proposal.audit || null);
      return { ok: true, message: "Done. It's moved on your calendar." + (logged ? "" : " (I could not write the audit note.)") };
    }
    if (proposal.action === "resident_appointment_add") {
      const row = await runAppointmentAdd(proposal.args);
      const logged = await audit("resident_appointment_add", "resident_transportation", row?.id || "", proposal.audit || null);
      return { ok: true, message: "Done. It's on the resident's PCP & Transportation tab, and the overseer's tasks follow as for any appointment." + (logged ? "" : " (I could not write the audit note.)") };
    }
    if (proposal.action === "resident_compliance_date") {
      const row = await runComplianceDate(proposal.args);
      const logged = await audit("resident_compliance_date", proposal.args.form + "_record", row?.id || "", proposal.audit || null);
      return { ok: true, message: "Done. The date is saved on the Compliance tab." + (logged ? "" : " (I could not write the audit note.)") };
    }
    if (proposal.action === "task_add_self") {
      const t = await runTaskAdd(proposal.args);
      const logged = await audit("task_add_self", "task", t?.id || "", proposal.audit || null);
      return { ok: true, message: "Done. It's on your task list." + (logged ? "" : " (I could not write the audit note.)") };
    }
    if (proposal.action === "task_add_note") {
      const c = await runTaskNote(proposal.args);
      const logged = await audit("task_add_note", "task", proposal.args.task_id, { ...(proposal.audit || {}), comment: c?.id || null });
      return { ok: true, message: "Done. The note is on the task." + (logged ? "" : " (I could not write the audit note.)") };
    }
    if (proposal.action === "task_mark_done") {
      const t = await runTaskDone(proposal.args);
      const logged = await audit("task_mark_done", "task", t?.id || "", proposal.audit || null);
      return { ok: true, message: "Done. The task is marked done." + (logged ? "" : " (I could not write the audit note.)") };
    }
    if (proposal.action === "task_extension") {
      const r = await runTaskExtension(proposal.args);
      const logged = await audit("task_extension", "task", r?.id || "", proposal.audit || null);
      return { ok: true, message: "Done. Your request for more time went in. The Tasks page shows whether it was applied or is waiting for approval." + (logged ? "" : " (I could not write the audit note.)") };
    }
  } catch (e) {
    return { ok: false, message: e?.message || "That did not work." };
  }
  return { ok: false, message: "I can't do that from here." };
}
