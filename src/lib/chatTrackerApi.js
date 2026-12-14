/**
 * chatTrackerApi — the ONLY place the browser touches the Chat Tracker
 * engagement functions. Split from chatTracker.js so the rules there stay
 * importable by tests without the Supabase client.
 *
 * Every mutator runs its DRY RUN first and returns the preview, so a refusal
 * is raised before anything is written and the person sees the database's own
 * sentence rather than a code. The tables behind these are RLS-on with no
 * client policy, so these five functions are the only way in.
 */
import { supabase } from "@/lib/supabaseClient";
import { cleanReason } from "@/lib/chatTracker";

async function call(fn, args) {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(error.message || `${fn} failed`);
  return data;
}

export const CHAT_TRACKER_QUERY_KEY = ["ai-dev-chat-tracker"];

export function fetchChatTrackerOverview() {
  return call("ai_dev_chat_tracker_overview", {});
}

/** Preview, then commit. Returns { preview, result }. */
export async function engageChat(sourceId) {
  const preview = await call("ai_dev_chat_engage", { p_source_id: sourceId, p_dry_run: true });
  if (preview?.engaged === false && preview?.dry_run !== true) {
    return { preview, result: preview };            // refused; nothing attempted
  }
  const result = await call("ai_dev_chat_engage", { p_source_id: sourceId, p_dry_run: false });
  return { preview, result };
}

export async function disengageChat(sourceId, reason) {
  const p_reason = cleanReason(reason);
  const preview = await call("ai_dev_chat_disengage", {
    p_source_id: sourceId, p_reason, p_dry_run: true,
  });
  if (preview?.disengaged === false && preview?.dry_run !== true) {
    return { preview, result: preview };
  }
  const result = await call("ai_dev_chat_disengage", {
    p_source_id: sourceId, p_reason, p_dry_run: false,
  });
  return { preview, result };
}

export async function reengageChat(sourceId) {
  const preview = await call("ai_dev_chat_reengage", { p_source_id: sourceId, p_dry_run: true });
  if (preview?.reengaged === false && preview?.dry_run !== true) {
    return { preview, result: preview };
  }
  const result = await call("ai_dev_chat_reengage", { p_source_id: sourceId, p_dry_run: false });
  return { preview, result };
}

/**
 * The chats whose stamp in the artifact is out of date. The CRM cannot write
 * to the artifact, so this is a worklist for a Claude session, and the section
 * shows the count so the backlog is never invisible.
 */
export function fetchStampPending() {
  return call("ai_dev_chat_stamp_pending", {});
}
