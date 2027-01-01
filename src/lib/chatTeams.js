// Teams-style chat: pure rules for the screens plus the calls added by migration 20270105211700 (reactions, quoted replies,
// favorites, list previews, Activity). The database decides who may see or do what; nothing here widens that.
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
import { parseChatNotes } from "@/lib/chatV1";

/** Keys must equal the CHECK on public.chat_reaction.kind (chatTeams.test.js compares them). */
export const REACTIONS = [
  { kind: "like", emoji: "👍", verb: "liked" },
  { kind: "heart", emoji: "❤️", verb: "loved" },
  { kind: "laugh", emoji: "😆", verb: "laughed at" },
  { kind: "wow", emoji: "😮", verb: "was surprised by" },
  { kind: "sad", emoji: "😢", verb: "was sad about" },
  { kind: "party", emoji: "🎉", verb: "celebrated" },
];
export const reactionOf = (kind) => REACTIONS.find((r) => r.kind === kind) || REACTIONS[0];

export const EMOJIS = ["😀", "😂", "😊", "😍", "😉", "😎", "🤔", "😅", "😢", "😡", "👍", "👎", "👏", "🙏", "💪", "👋", "❤️", "🎉", "🔥", "✅", "❌", "⚠️", "⭐", "💯", "📷", "📎", "📅", "⏰", "🏠", "🚗", "💊", "☕"];

const PT = "America/Los_Angeles";
const dayKey = (d) => new Date(d).toLocaleDateString("en-CA", { timeZone: PT });

export const clockTime = (at) => (at ? new Date(at).toLocaleTimeString("en-US", { timeZone: PT, hour: "numeric", minute: "2-digit" }) : "");

/** "Today", "Yesterday", "Mon, Dec 28" (Pacific). */
export function dayLabel(at, now = new Date()) {
  const k = dayKey(at);
  if (k === dayKey(now)) return "Today";
  if (k === dayKey(new Date(now.getTime() - 86400000))) return "Yesterday";
  return new Date(at).toLocaleDateString("en-US", { timeZone: PT, weekday: "short", month: "short", day: "numeric" });
}
/** Short stamp for a list row: the time today, else the date. */
export function shortStamp(at, now = new Date()) {
  if (!at) return "";
  if (dayKey(at) === dayKey(now)) return clockTime(at);
  return new Date(at).toLocaleDateString("en-US", { timeZone: PT, month: "numeric", day: "numeric" });
}

export function initials(name) {
  const p = String(name || "").trim().split(/\s+/).filter(Boolean);
  return ((p[0]?.[0] || "?") + (p.length > 1 ? p[p.length - 1][0] : "")).toUpperCase();
}
const COLORS = ["#4f6bed", "#0f7b6c", "#b4540a", "#9b3fa8", "#a4262c", "#3a7d1f", "#5b5fc7", "#00708a"];
export function avatarColor(name) {
  let h = 0;
  for (const c of String(name || "")) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
}

/** The preview line of a chat row: "You: ...", "Mike: ..." in a group, or just the text. */
export function previewLine(extra, isGroup) {
  if (!extra?.last_at) return "No messages yet";
  const text = extra.last_deleted ? "Message deleted" : String(extra.last_snippet || "").replace(/\s+/g, " ");
  if (extra.last_mine) return `You: ${text}`;
  return isGroup ? `${String(extra.last_from || "").split(" ")[0]}: ${text}` : text;
}

/** "Bob liked", "Bob + 2 reacted", "Bob replied to you", "Bob mentioned you". */
export function activityTitle(a) {
  if (a.kind === "mention") return `${a.actor_name} mentioned you`;
  if (a.kind === "reply") return `${a.actor_name} replied to you`;
  return a.others > 0 ? `${a.actor_name} + ${a.others} reacted` : `${a.actor_name} ${reactionOf(a.reaction).verb} your message`;
}

/** "Seen by Ann, Bob, Cy +2"; "Seen by everyone" when all have. */
export function seenSummary(rows, at, max = 3) {
  if (!at || !Array.isArray(rows) || !rows.length) return "";
  const t = new Date(at).getTime();
  const seen = rows.filter((r) => r?.last_read_at && new Date(r.last_read_at).getTime() >= t).map((r) => String(r.name || "").split(" ")[0]);
  if (!seen.length) return "";
  if (rows.length === 1) return "Seen";
  if (seen.length === rows.length) return "Seen by everyone";
  return `Seen by ${seen.slice(0, max).join(", ")}${seen.length > max ? ` +${seen.length - max}` : ""}`;
}

/** Split text into plain and http(s) link pieces. */
export function linkParts(text) {
  return String(text || "").split(/(https?:\/\/[^\s<>"]+)/g).filter(Boolean).map((t) => ({ text: t, link: /^https?:\/\//.test(t) }));
}

/** Files on a paste or drop event (pasted screenshots get a name). */
export function filesFrom(transfer) {
  return Array.from(transfer?.files || []).map((f, i) =>
    f.name && f.name !== "image.png" ? f : new File([f], `pasted-${Date.now()}-${i + 1}.${(f.type.split("/")[1] || "png").replace("jpeg", "jpg")}`, { type: f.type }));
}

/**
 * A phone set to "Desktop site" reports a wide page on a small screen, so everything is tiny. Returns how much to enlarge
 * the chat (1 = not that case).
 */
export function phoneZoom({ innerWidth, screenWidth, touch }) {
  if (!touch || !screenWidth || screenWidth >= 600 || innerWidth <= screenWidth * 1.3) return 1;
  return Math.min(innerWidth / screenWidth, 3);
}

async function rpc(fn, args) {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw error;
  return data;
}
export const chatReact = (message, kind, on) => rpc("chat_react", { p_message: message, p_kind: kind, p_on: on });
export const chatReplySet = (message, replyTo) => rpc("chat_reply_set", { p_message: message, p_reply_to: replyTo });
export const chatFavoriteSet = (thread, on) => rpc("chat_favorite_set", { p_thread: String(thread), p_on: on });
export const chatThreadExtras = (thread) => rpc("chat_thread_extras", { p_thread: String(thread) });
export const chatListExtras = () => rpc("chat_list_extras", {});
export const chatActivity = (q = "") => rpc("chat_activity", { p_q: q.trim() || null, p_limit: 60 });
export const chatActivityMarkSeen = () => rpc("chat_activity_mark_seen", {});

/** Names only: a chat screen never shows an email address (owner rule 2027-01-01). */
export const personName = (u) => `${u?.first_name || ""} ${u?.last_name || ""}`.trim() || "No name on file";

/** The one-to-one chat with this person: the existing one (whoever started it), else a new one. */
export async function openDirectChat(me, other) {
  const all = await base44.entities.CommunicationThread.filter({ inbox_type: "internal", department_key: "internal" });
  const existing = all.find((t) => {
    const n = parseChatNotes(t);
    return !n.isGroup && n.ids.includes(me.id) && n.ids.includes(other.id);
  });
  if (existing) return existing;
  return base44.entities.CommunicationThread.create({
    inbox_type: "internal", department_key: "internal", source_channel: "internal",
    subject: personName(other), status: "open", assigned_to: me.id,
    notes: JSON.stringify({ participant_ids: [me.id, other.id], participant_names: [personName(me), personName(other)], is_group: false }),
  });
}
