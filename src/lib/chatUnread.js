// Internal Chat unread: the query key and the pure total. The database (chat_unread_counts / chat_mark_read,
// migration 20270104083100) decides who is a participant and what is unread; nothing here widens that.
export const CHAT_UNREAD_QUERY_KEY = "chat-unread-counts";

/** Total unread chat messages across the rows chat_unread_counts() returned. */
export function chatUnreadTotal(rows) {
  if (!Array.isArray(rows)) return 0;
  return rows.reduce((n, r) => n + (Number.isInteger(r?.unread) && r.unread > 0 ? r.unread : 0), 0);
}

export function chatUnreadLabel(total) {
  if (!total || total < 1) return null;
  return total > 99 ? "99+" : String(total);
}

/** thread_id -> unread count, for bolding a chat in a list. */
export function chatUnreadByThread(rows) {
  const m = {};
  if (Array.isArray(rows)) for (const r of rows) if (r?.thread_id && r.unread > 0) m[String(r.thread_id)] = r.unread;
  return m;
}
