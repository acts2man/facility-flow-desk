// Every call the first-week check makes. All are RPCs: the tables have RLS on with no policy and no grant.
import { supabase } from "@/lib/supabaseClient";

async function call(fn, args) {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) {
    const e = new Error(error.message || `${fn} failed`);
    e.code = error.code;
    throw e;
  }
  return data;
}

export const fetchFirstWeekCheck = (residentId) => call("placement_first_week_get", { p_resident: residentId });
export const saveFirstWeekCheck = ({ residentId, items, overall, comments }) =>
  call("placement_first_week_save", { p_resident: residentId, p_items: items, p_overall: overall, p_comments: comments || null });
export const reviewFirstWeekCheck = ({ checkId, decision, note }) =>
  call("placement_first_week_review", { p_check: checkId, p_decision: decision, p_note: note });
export const fetchFirstWeekFlags = () => call("placement_first_week_flags");
export const fetchCanSetWindow = () => call("placement_quality_can_set");
export const setReviewWindow = ({ days, note, dryRun = true }) =>
  call("placement_quality_set_window", { p_days: days, p_note: note, p_dry_run: dryRun });
