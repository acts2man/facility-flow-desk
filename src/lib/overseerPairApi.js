// Training pair that shares work (migration 20270105030000, docs/OVERSEER_COVER.md). Thin wrappers over the database functions; the database
// decides who may do what. Every read fails quietly (an empty list / null), so a screen without the migration looks as it did before.
import { supabase } from "@/lib/supabaseClient";
import { clearDraft as clearWalkthroughDraft, walkthroughDraftId } from "@/lib/overseerWalkthroughLogic";
import { clearDraft as clearScorecardDraft } from "@/lib/overseerScorecardView";

const FAILED = "That did not go through. Check your signal and try again.";

/** Forms the other half of the pair started and has not finished. */
export async function pairForms() {
  try {
    const { data, error } = await supabase.rpc("overseer_pair_forms");
    return !error && data?.ok && Array.isArray(data.forms) ? data.forms : [];
  } catch { return []; }
}

export async function takeOverForm(form) {
  try {
    const { data, error } = await supabase.rpc("overseer_form_take_over", { p_kind: form.kind, p_form_id: form.form_id });
    if (error) return { ok: false, error: FAILED };
    return data?.ok ? data : { ok: false, error: data?.error || FAILED };
  } catch { return { ok: false, error: FAILED }; }
}

/** When the form last changed hands, in ms; null when it never did or the answer could not be read. */
export async function lastHandoffMs(formId) {
  try {
    const { data, error } = await supabase.rpc("overseer_form_last_handoff", { p_form_id: formId });
    const ms = !error && typeof data === "string" ? Date.parse(data) : NaN;
    return Number.isNaN(ms) ? null : ms;
  } catch { return null; }
}

/** True when answers kept on this phone are older than the last hand-over, so sending them could undo the other person's work. */
export const draftIsStale = (savedAt, handoffMs) => handoffMs != null && !(Number(savedAt) > handoffMs);

/** After taking a form over, this phone's own leftovers for that home and week are not this form's answers. */
export function forgetLocalDraft(storage, userId, form) {
  if (form.kind === "walkthrough") {
    clearWalkthroughDraft(storage, walkthroughDraftId({ userId, facilityId: form.facility_id, isPractice: false, weekStart: form.week_start }));
  } else if (form.kind === "scorecard") {
    clearScorecardDraft(storage, form.facility_id, form.scorecard_kind, form.week_start);
  }
}

export async function setSharedWork(coverId, on) {
  try {
    const { data, error } = await supabase.rpc("overseer_cover_set_shared", { p_cover_id: coverId, p_on: on, p_dry_run: false });
    if (error) return { ok: false, error: error.message || FAILED };
    return data?.ok ? data : { ok: false, error: data?.error || FAILED };
  } catch { return { ok: false, error: FAILED }; }
}
