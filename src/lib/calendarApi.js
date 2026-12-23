// Overseer calendar: every database call the screens make (migration 20261223093700). The tables have no client grant, so these
// functions are the only way in. A refusal comes back as a thrown Error carrying the database's own sentence; an answer of
// { ok: false } is thrown the same way, so a caller has one path for "it did not happen".
import { supabase } from "@/lib/supabaseClient";
import { base44 } from "@/api/base44Client";

function friendly(error) {
  if (!error) return "Something went wrong.";
  if (error.code === "42501") return error.message || "You do not have access to this.";
  if (error.code === "PGRST202" || /could not find the function/i.test(error.message || "")) return "The calendar is not set up yet.";
  return error.message || "Something went wrong.";
}

async function call(name, args) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) { const e = new Error(friendly(error)); e.code = error.code; throw e; }
  if (data && data.ok === false) { const e = new Error(data.error || "That did not work."); e.code = data.code; throw e; }
  return data;
}

export const calendarPeople = () => call("calendar_people");
export const calendarRead = (from, to, userIds) => call("calendar_read", { p_from: from, p_to: to, p_user_ids: userIds });
export const calendarHomeResidents = (facilityId) => call("calendar_home_residents", { p_facility_id: facilityId });
const ROUND2_SAVE_ARGS = ["p_location_type", "p_location_name", "p_location_address", "p_location_facility_id", "p_other_reason", "p_invites"];
/**
 * Save an activity. Until migration 20261224180700 is live the database only knows the first ten arguments; then the save is
 * tried again without the new ones (place, reason, invites are not kept) rather than failing.
 */
export async function calendarEntrySave(args) {
  try {
    return await call("calendar_entry_save", args);
  } catch (e) {
    if (e.code !== "PGRST202") throw e;
    const old = { ...args };
    for (const k of ROUND2_SAVE_ARGS) delete old[k];
    return call("calendar_entry_save", old);
  }
}
export const calendarEntryRespond = (id, accept) => call("calendar_entry_respond", { p_id: id, p_accept: !!accept });
export const calendarInvitable = () => call("calendar_invitable");
export const calendarPlaces = (type, residentId) => call("calendar_places", { p_type: type, p_resident_id: residentId || null });
export const calendarTaskPlanSet = (taskId, date) => call("calendar_task_plan_set", { p_task_id: taskId, p_date: date || null });
export const calendarEntryCancel = (id, reason) => call("calendar_entry_cancel", { p_id: id, p_reason: reason || null });
export const calendarEntryFollowup = (id, due, text) => call("calendar_entry_followup", { p_id: id, p_due: due, p_text: text });
export const calendarEntryLinkNote = (id, noteId) => call("calendar_entry_link_note", { p_id: id, p_note_id: noteId });
export const calendarBlockSave = ({ id, from, to, reason, note }) =>
  call("calendar_block_save", { p_id: id || null, p_from: from, p_to: to, p_reason: reason, p_note: note || null });
export const calendarOutOn = (date, userIds) => call("calendar_out_on", { p_date: date, p_user_ids: userIds });
export const calendarBlockCancel = (id) => call("calendar_block_cancel", { p_id: id });
export const calendarShareList = () => call("calendar_share_list");
export const calendarShareSet = (viewerId, on) => call("calendar_share_set", { p_viewer: viewerId, p_on: !!on });

export function calendarEntryCheck(id, which, pos) {
  const saved = pos && Number.isFinite(pos.lat) && Number.isFinite(pos.lng);
  return call("calendar_entry_check", {
    p_id: id, p_which: which, p_result: saved ? "saved" : "location_off",
    p_lat: saved ? pos.lat : null, p_lng: saved ? pos.lng : null, p_accuracy_m: saved && Number.isFinite(pos.accuracy) ? pos.accuracy : null,
  });
}

/** The phone's location for a check-in, or null when it is off, refused or slow (the check-in is still recorded). */
export function currentPosition({ timeoutMs = 10000 } = {}) {
  return new Promise((resolve) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) { resolve(null); return; }
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const timer = setTimeout(() => finish(null), timeoutMs + 500);
    navigator.geolocation.getCurrentPosition(
      (p) => { clearTimeout(timer); finish({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }); },
      () => { clearTimeout(timer); finish(null); },
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 60000 },
    );
  });
}

/**
 * "Do you want me to add this note to the resident's account?" -> yes. Writes the note through the CRM's usual note path
 * (ResidentNote, the same insert the resident page makes; the database stamps who wrote it), then links it to the activity.
 * Returns the note id.
 */
export async function addVisitNote({ entryId, residentId, body, noteType, authorId, authorRole }) {
  const note = await base44.entities.ResidentNote.create({
    resident_id: residentId, note_type: noteType, body,
    author_user_id: authorId || null, author_role: authorRole || null,
    pinned: false, attachments: [], thread: [],
  });
  if (note?.id && entryId) {
    try { await calendarEntryLinkNote(entryId, note.id); } catch { /* the note is saved; only the link is missing */ }
  }
  return note?.id || null;
}
