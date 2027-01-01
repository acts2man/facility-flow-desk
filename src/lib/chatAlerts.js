// Internal Chat live alerts: the pure rules. The pop-up, toast and desktop notification say the same generic thing and
// never carry a name, a resident or any message text (chats may name residents; a desktop notification shows on a locked
// screen). Who is a participant is decided by isInternalParticipant(), the same rule the chat list applies.
import { isInternalParticipant } from "@/lib/threadAccess";

export const INTERNAL_DIRECTION = "internal";
export const CHAT_ALERT_TITLE = "New chat message";
export const CHAT_ALERT_BODY = "Open Chat to read it.";
export const CHAT_DESKTOP_TAG = "crm-chat";

/**
 * Should this person be alerted about a live internal message?
 * No for: a message they sent, a thread they are not in, the thread they have open while looking at the tab.
 */
export function shouldAlertChat({ message, thread, user, activeThreadId = null, tabHidden = false } = {}) {
  if (!message || !thread || !user) return false;
  if (message.direction !== INTERNAL_DIRECTION) return false;
  const from = String(message.from_email || "").trim().toLowerCase();
  if (from && user.email && from === String(user.email).trim().toLowerCase()) return false;
  if (!isInternalParticipant(thread, user)) return false;
  if (activeThreadId && String(activeThreadId) === String(message.thread_id) && !tabHidden) return false;
  return true;
}

export function chatOpenPath(threadId) {
  return `/communications?tab=conversations&thread=${encodeURIComponent(threadId)}`;
}
