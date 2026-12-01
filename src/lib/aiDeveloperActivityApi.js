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

// ---------------------------------------------------------------------------------------------------------------------
// Progress on a follow-up that is still open. Every call is administrator-gated in the database as well; nothing here is
// a permission check. Progress is recorded in the ONE authoritative activity log, not a parallel history.
export const recordFollowupProgress = ({ followupId, kind, summary, detail = null, refs = {}, workState = "n_a", nextAction = null }) =>
  call("ai_developer_followup_progress_record", {
    p_followup: followupId, p_kind: kind, p_summary: summary, p_detail: detail,
    p_refs: refs, p_work_state: workState, p_next_action: nextAction,
  });

// Marking one acceptance criterion. `verified_in_production` needs an https evidence URL - the database refuses without.
export const setFollowupCriterion = ({ followupId, idx, state, evidenceUrl = null, note = null }) =>
  call("ai_developer_followup_criterion_set", {
    p_followup: followupId, p_idx: idx, p_state: state, p_evidence_url: evidenceUrl, p_note: note,
  });

export const listFollowupProgress = (followupId) =>
  call("ai_developer_followup_progress_list", { p_followup: followupId });

// What the next development cycle should pick up: open follow-ups with their unmet criteria and the last thing that
// happened. This is how unfinished work survives a cycle instead of living in somebody's memory.
export const listOpenFollowupWork = (limit = 50) =>
  call("ai_developer_followup_open_work", { p_limit: limit });

// Adopting a follow-up that was recorded before it could own an engineering thread. A follow-up with no thread is
// invisible to the dispatcher, so this is what makes older residue reachable by a later cycle.
export const adoptFollowup = (followupId) =>
  call("ai_developer_followup_adopt", { p_id: followupId });
