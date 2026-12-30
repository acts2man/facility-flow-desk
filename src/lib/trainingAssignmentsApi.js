/**
 * Citation and AWOL trainings (migration 20261230170000). Every call is one SECURITY DEFINER function; no table is touched
 * from the browser. Each call resolves to { ok:true, data } or { ok:false, error } and never throws.
 */
import { supabase } from "@/lib/supabaseClient";

export const TRAINING_FUNCTIONS = Object.freeze([
  "training_assignment_list",
  "training_assignment_roster",
  "training_assignment_launch",
  "training_mark_in_person",
  "training_my_list",
  "training_my_complete",
  "training_person_reset",
]);

let transport = (name, args) => supabase.rpc(name, args);
/** Test seam. Pass null to restore the real client. */
export function setTrainingTransport(fn) {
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

export const listTrainings = () => call("training_assignment_list", undefined);
export const trainingRoster = (id) => call("training_assignment_roster", { p_id: id });
export const launchTraining = (id, f) =>
  call("training_assignment_launch", {
    p_id: id,
    p_delivery: f.delivery,
    p_video_url: f.delivery === "video" ? f.videoUrl : null,
    p_doc_urls: f.delivery === "documents" ? f.docUrls : [],
    p_instructions: f.instructions || null,
    p_session_date: f.delivery === "in_person" ? f.sessionDate : null,
    p_staff: f.staff,
    p_questions: f.delivery === "in_person" ? null : f.questions || null,
    p_topic: f.topic || null,
  });
export const markInPerson = (personId) => call("training_mark_in_person", { p_person: personId });
export const myTrainings = () => call("training_my_list", undefined);
export const completeMyTraining = (personId, name, answers) =>
  call("training_my_complete", { p_person: personId, p_name: name, p_answers: answers && answers.length ? answers : null });
export const resetTrainingPerson = (personId) => call("training_person_reset", { p_person: personId });

/** Emails the link to people with no login. Failure is reported, never thrown: the launch itself already succeeded. */
export async function notifyTraining(id) {
  try {
    const { data, error } = await supabase.functions.invoke("training-notify", { body: { assignment_id: id } });
    if (error) return { ok: false, error: error.message || "Email failed." };
    return { ok: true, data };
  } catch (e) {
    return { ok: false, error: e?.message || "Email failed." };
  }
}
