// Internal Chat version 1 helpers: pure rules plus the only calls to the chat_* database functions.
// The database (migration 20270104130200) decides who may do what; nothing here widens that.
import { supabase } from "@/lib/supabaseClient";

export const CHAT_META_KEY = "chat-meta";
export const CHAT_FILES_KEY = "chat-files";
export const CHAT_SEEN_KEY = "chat-seen";
export const CHAT_BUCKET = "chat-attachments";
export const CHAT_MAX_FILE_BYTES = 25 * 1024 * 1024;
export const CHAT_EDIT_WINDOW_NOTE = "Edits and deletes are kept on record.";

/** {participant_ids, participant_names, is_group} from thread.notes; never throws. */
export function parseChatNotes(thread) {
  try {
    const p = JSON.parse(thread?.notes || "{}") || {};
    return {
      ids: Array.isArray(p.participant_ids) ? p.participant_ids.map(String) : [],
      names: Array.isArray(p.participant_names) ? p.participant_names.map(String) : [],
      isGroup: p.is_group === true,
    };
  } catch {
    return { ids: [], names: [], isGroup: false };
  }
}

/** The "@name" fragment being typed at the end of the text, or null. */
export function mentionQuery(text) {
  const m = /(?:^|\s)@([A-Za-z][A-Za-z' -]{0,40})$/.exec(text || "");
  return m ? m[1] : null;
}

/** People whose full name starts with what was typed after the @. */
export function mentionMatches(query, people, limit = 5) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return [];
  return (people || []).filter((p) => p?.name && p.name.toLowerCase().startsWith(q)).slice(0, limit);
}

/** Replace the trailing "@fragment" with "@Full Name ". */
export function applyMention(text, name) {
  return String(text || "").replace(/(^|\s)@[A-Za-z][A-Za-z' -]{0,40}$/, `$1@${name} `);
}

/** One line under the newest of my messages: who has read it. */
export function seenByLine(rows, myLastMessageAt) {
  if (!myLastMessageAt || !Array.isArray(rows)) return "";
  const t = new Date(myLastMessageAt).getTime();
  const seen = rows.filter((r) => r?.last_read_at && new Date(r.last_read_at).getTime() >= t).map((r) => r.name).filter(Boolean);
  if (!seen.length) return "";
  if (rows.length > 1 && seen.length === rows.length) return "Seen by everyone";
  return `Seen by ${seen.join(", ")}`;
}

export function safeFileName(name) {
  return String(name || "file").replace(/[^A-Za-z0-9._-]/g, "_").slice(-120) || "file";
}

async function rpc(fn, args) {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw error;
  return data;
}

export const chatMeta = (thread) => rpc("chat_message_meta", { p_thread: String(thread) });
export const chatSeenBy = (thread) => rpc("chat_seen_by", { p_thread: String(thread) });
export const chatSearch = (q) => rpc("chat_search", { p_q: q });
export const chatAttachments = (thread) => rpc("chat_attachments", { p_thread: String(thread) });
export const chatEdit = (message, body) => rpc("chat_edit_message", { p_message: message, p_body: body });
export const chatDelete = (message) => rpc("chat_delete_message", { p_message: message });
export const chatGroupUpdate = (thread, name, add, remove) =>
  rpc("chat_group_update", { p_thread: String(thread), p_name: name || null, p_add: add || [], p_remove: remove || [] });

/** Upload one file to the private bucket under the chat's folder and record it against my message. */
export async function chatAttachFile(thread, message, file) {
  if (!file || file.size > CHAT_MAX_FILE_BYTES) throw new Error("Files must be 25 MB or smaller.");
  const path = `${thread}/${message}/${Date.now()}-${safeFileName(file.name)}`;
  const up = await supabase.storage.from(CHAT_BUCKET).upload(path, file, { contentType: file.type || "application/octet-stream" });
  if (up.error) throw up.error;
  return rpc("chat_attach_record", { p_message: message, p_path: path, p_filename: file.name, p_type: file.type || null, p_size: file.size });
}

export async function chatFileUrl(path) {
  const { data, error } = await supabase.storage.from(CHAT_BUCKET).createSignedUrl(path, 60);
  if (error) throw error;
  return data.signedUrl;
}

/** Enter sends on a computer. On a phone or tablet (touch keyboard, no Shift+Enter) it starts a new line; Send sends. */
export function enterSends(win = typeof window === "undefined" ? undefined : window) {
  return !win?.matchMedia?.("(pointer: coarse)")?.matches;
}
