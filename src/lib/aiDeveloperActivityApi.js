// The only place the browser reads the activity log and acts on follow-ups. Every function below is administrator-gated
// in the database as well; nothing here is a permission check.
import { supabase } from "@/lib/supabaseClient";

const call = async (fn, args) => {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw error;
  return data;
};

export const fetchActivityFeed = ({ from = null, to = null, search = null, kinds = null, limit = 200 } = {}) =>
  call("ai_developer_activity_feed", { p_from: from, p_to: to, p_search: search, p_kinds: kinds, p_limit: limit });
export const fetchActivitySummary = (day = null) => call("ai_developer_activity_summary", { p_day: day });

export const fetchFollowups = (status = null) => call("ai_developer_followup_list", { p_status: status, p_limit: 200 });
export const resolveFollowup = (id, verifiedNote) => call("ai_developer_followup_resolve", { p_id: id, p_verified_note: verifiedNote });
export const cancelFollowup = (id, reason) => call("ai_developer_followup_cancel", { p_id: id, p_reason: reason });
export const wontDoFollowup = (id, decision) => call("ai_developer_followup_wont_do", { p_id: id, p_decision: decision });
export const reopenFollowup = (id, reason) => call("ai_developer_followup_reopen", { p_id: id, p_reason: reason });
export const blockFollowup = (id, blocker) => call("ai_developer_followup_block", { p_id: id, p_blocker: blocker });
export const followupHandoff = (id) => call("ai_developer_followup_handoff", { p_id: id });
