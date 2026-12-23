/**
 * Lead follow-ups: the only two database calls (migration 20261215213000).
 * Both are SECURITY DEFINER RPCs that refuse anyone without a pipeline seat.
 * The setter runs its dry run first, so a refusal comes back before anything
 * is written.
 */
import { supabase } from "@/lib/supabaseClient";

function unwrap({ data, error }) {
  if (error) throw error;
  return data;
}

function refuseIfNotOk(res) {
  if (res && res.ok === false) throw new Error(res.error || "The follow-up could not be saved.");
  return res;
}

/** `{ departments: [{value, role, holders}], roles: [{value, holders}], people: [{id, name, role}] }` */
export async function fetchLeadFollowupTargets() {
  return unwrap(await supabase.rpc("lead_followup_targets"));
}

function args(leadId, dueDate, note, route) {
  return {
    p_lead_id: leadId,
    p_due_date: dueDate || null,
    p_note: note || null,
    p_route_kind: route?.kind || null,
    p_route_value: route?.value || null,
  };
}

/** Dry run only: who would get it. Throws with the database's sentence on refusal. */
export async function previewLeadFollowup(leadId, dueDate, note, route) {
  return refuseIfNotOk(unwrap(await supabase.rpc("lead_followup_set", { ...args(leadId, dueDate, note, route), p_dry_run: true })));
}

/** Real call. A null due date cancels the lead's open follow-ups. */
export async function setLeadFollowup(leadId, dueDate, note, route) {
  return refuseIfNotOk(unwrap(await supabase.rpc("lead_followup_set", { ...args(leadId, dueDate, note, route), p_dry_run: false })));
}
