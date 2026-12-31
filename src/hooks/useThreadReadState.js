import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { INBOX_UNREAD_14D_KEY } from "@/hooks/useInboxUnreadCounts";

/**
 * Per-user thread read/unread state.
 * Unread = current real user never opened the thread, OR a newer message arrived
 * since they last opened it. Keys on actualUser.id (== auth.uid()), per the View-As rule.
 */
export function useThreadReadState() {
  const { actualUser, isImpersonating } = useAuth();
  const qc = useQueryClient();
  const userId = actualUser?.id;
  const readKey = ["communication-thread-read-state", userId];

  const { data: readRows } = useQuery({
    queryKey: readKey,
    queryFn: () => base44.entities.CommunicationThreadReadState.filter({ user_id: userId }),
    enabled: !!userId,
    refetchInterval: 20000,
  });

  const readMap = {};
  if (Array.isArray(readRows)) {
    for (const r of readRows) if (r?.thread_id) readMap[r.thread_id] = r.read_at;
  }

  const isThreadUnread = useCallback(
    (thread) => {
      if (!thread) return false;
      const activity = thread.last_message_at || thread.created_date || thread.created_at;
      if (!activity) return false;
      const readAt = readMap[thread.id];
      if (!readAt) return true;
      return new Date(readAt).getTime() < new Date(activity).getTime();
    },
    [readRows]
  );

  const markThreadRead = useCallback(
    (threadId) => {
      if (!threadId || !userId || isImpersonating) return;
      const nowIso = new Date().toISOString();
      qc.setQueryData(readKey, (old) => {
        const list = Array.isArray(old) ? [...old] : [];
        const i = list.findIndex((r) => r.thread_id === threadId);
        if (i >= 0) list[i] = { ...list[i], read_at: nowIso, is_read: true };
        else list.push({ thread_id: threadId, user_id: userId, read_at: nowIso, is_read: true });
        return list;
      });
      base44.functions
        .invoke("markThreadRead", { thread_id: threadId })
        .then(() => {
          qc.invalidateQueries({ queryKey: readKey });
          qc.invalidateQueries({ queryKey: [INBOX_UNREAD_14D_KEY] });
        })
        .catch(() => {});
    },
    [qc, userId, isImpersonating]
  );

  return { isThreadUnread, markThreadRead, readMap };
}
