/**
 * Caregiver onboarding and training: every call is one SECURITY DEFINER function
 * (migration 20261230125000). No table is touched from the browser.
 * Each call resolves to { ok:true, data } or { ok:false, error } and never throws.
 */
import { supabase } from "@/lib/supabaseClient";

export const ONBOARDING_FUNCTIONS = Object.freeze([
  "staff_onboarding_get",
  "staff_hiring_save",
  "staff_association_complete",
  "staff_health_record",
  "staff_training_add",
  "staff_training_void",
  "staff_training_session_start",
  "staff_training_session_stop",
  "staff_onboarding_overview",
  "staff_lic501_report",
  "staff_llc_training_status",
]);

let transport = (name, args) => supabase.rpc(name, args);
/** Test seam. Pass null to restore the real client. */
export function setOnboardingTransport(fn) {
  transport = typeof fn === "function" ? fn : (name, args) => supabase.rpc(name, args);
}

async function call(name, args) {
  try {
    const { data, error } = await transport(name, args);
    if (error) return { ok: false, error: error.message || "Request failed." };
    return { ok: true, data };
  } catch (e) {
    return { ok: false, error: e?.message || "Request failed." };
  }
}

export const getOnboarding = (staffId) => call("staff_onboarding_get", { p_staff: staffId });
export const saveHiring = (staffId, p) => call("staff_hiring_save", { p_staff: staffId, p });
export const completeAssociation = (staffId, facilityId, on, note = null) =>
  call("staff_association_complete", { p_staff: staffId, p_facility: facilityId, p_on: on, p_note: note });
export const recordHealth = (staffId, llc, healthOn, tbOn) =>
  call("staff_health_record", { p_staff: staffId, p_llc: llc, p_health_on: healthOn || null, p_tb_on: tbOn || null });
export const addTraining = (a) =>
  call("staff_training_add", {
    p_staff: a.staffId, p_llc: a.llc, p_kind: a.kind, p_module: a.module || null, p_date: a.date,
    p_hours: Number(a.hours), p_trainer: a.trainer, p_basis: a.basis || "certified_administrator",
    p_facility: a.facility || null, p_notes: a.notes || null,
  });
export const voidTraining = (entryId, reason) => call("staff_training_void", { p_entry: entryId, p_reason: reason });
export const startSession = (a) =>
  call("staff_training_session_start", {
    p_staff: a.staffId, p_llc: a.llc, p_kind: a.kind, p_module: a.module || null, p_trainer: a.trainer,
    p_basis: a.basis || "certified_administrator", p_facility: a.facility || null,
  });
export const stopSession = (sessionId, notes = null) =>
  call("staff_training_session_stop", { p_session: sessionId, p_notes: notes });
export const getOverview = (facilityId) => call("staff_onboarding_overview", { p_facility: facilityId });
export const getLic501Report = () => call("staff_lic501_report", {});
export const getLlcTrainingStatus = (staffId, facilityId) =>
  call("staff_llc_training_status", { p_staff: staffId, p_facility: facilityId });

/** True when the board should ask "Is this a training?": the person has never worked at this company and
 *  has not finished the initial hours there. Anything unknown asks nothing. */
export function shouldAskIsTraining(status) {
  return !!(status && status.known && status.worked_here_before === false && !status.initial_completed);
}
