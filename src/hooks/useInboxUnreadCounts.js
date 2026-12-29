import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { useAuth } from "@/lib/AuthContext";

export const INBOX_UNREAD_14D_KEY = "communications-inbox-unread-14d";

/**
 * Sidebar team-inbox badge numbers: threads this login can see that received an
 * inbound email in the last 14 days and that this login has not opened since.
 * Counted in the database (communication_new_email_counts, which also applies
 * the inbox access rules), so it no longer depends on how many threads the page
 * loaded. Read state is per login: two people see different numbers for the same
 * inbox when they have opened different threads. Older unread mail stays in the
 * list and under the Unread filter; only this badge number is limited to 14 days.
 *
 * Returns a { [departmentKey]: number } map, or null while loading, on error, or
 * while "view as" is on (the database counts the real login); callers then keep
 * their own count.
 */
export function useInboxUnreadCounts() {
  const { actualUser, isImpersonating } = useAuth();
  const userId = actualUser?.id || null;
  const { data } = useQuery({
    queryKey: [INBOX_UNREAD_14D_KEY, userId],
    queryFn: async () => {
      const since = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();
      const { data: rows, error } = await supabase.rpc("communication_new_email_counts", { p_since: since });
      if (error) throw error;
      const map = {};
      for (const r of Array.isArray(rows) ? rows : []) map[r.inbox_key] = Number(r.thread_count) || 0;
      return map;
    },
    enabled: !!userId && !isImpersonating,
    refetchInterval: 60 * 1000,
    staleTime: 30 * 1000,
    retry: false,
  });
  return !userId || isImpersonating ? null : (data || null);
}
