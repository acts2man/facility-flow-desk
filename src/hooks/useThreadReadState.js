import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/supabaseClient";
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

  // Mark many threads read or unread at once (bulk buttons and the right-click menu).
  // Read = one row per thread with read_at now; unread = the row is removed, so the
  // thread reads as never opened. Both touch only this person's own rows
  // (row security: user_id = auth.uid()). Resolves to an error message or null.
  const setThreadsReadState = useCallback(
    async (threadIds, read) => {
      const ids = [...new Set((threadIds || []).filter(Boolean))];
      if (!ids.length || !userId || isImpersonating) return null;
      const nowIso = new Date().toISOString();
      qc.setQueryData(readKey, (old) => {
        const list = Array.isArray(old) ? [...old] : [];
        const set = new Set(ids);
        const kept = list.filter((r) => !set.has(r.thread_id));
        if (!read) return kept;
        return [...kept, ...ids.map((id) => ({ thread_id: id, user_id: userId, read_at: nowIso, is_read: true }))];
      });
      try {
        for (let i = 0; i < ids.length; i += 200) {
          const chunk = ids.slice(i, i + 200);
          const { error } = read
            ? await supabase.from("communication_thread_read_state").upsert(
                chunk.map((id) => ({ thread_id: id, user_id: userId, read_at: nowIso, is_read: true, updated_at: nowIso })),
                { onConflict: "thread_id,user_id" },
              )
            : await supabase.from("communication_thread_read_state").delete().eq("user_id", userId).in("thread_id", chunk);
          if (error) throw error;
        }
        return null;
      } catch (e) {
        return e?.message || "Could not save";
      } finally {
        qc.invalidateQueries({ queryKey: readKey });
        qc.invalidateQueries({ queryKey: [INBOX_UNREAD_14D_KEY] });
      }
    },
    [qc, userId, isImpersonating]
  );

  return { isThreadUnread, markThreadRead, readMap, setThreadsReadState };
}
