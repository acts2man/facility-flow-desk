import React from "react";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { supabase } from "@/lib/supabaseClient";
import { useAuth } from "@/lib/AuthContext";
import { CHAT_UNREAD_QUERY_KEY, chatUnreadTotal, chatUnreadLabel } from "@/lib/chatUnread";

/** Blue count beside the Communications menu: chat messages from other people you have not opened yet. */
export default function ChatUnreadBadge({ className = "text-xs ml-1 bg-blue-100 text-blue-700" }) {
  const { actualUser, isImpersonating } = useAuth();
  const userId = actualUser?.id || null;
  const { data: rows = [] } = useQuery({
    queryKey: [CHAT_UNREAD_QUERY_KEY, userId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("chat_unread_counts");
      if (error) throw error;
      return Array.isArray(data) ? data : [];
    },
    enabled: !!userId && !isImpersonating,
    refetchInterval: 30 * 1000,
    staleTime: 15 * 1000,
    retry: false,
  });
  const label = chatUnreadLabel(chatUnreadTotal(rows));
  if (!label) return null;
  return (
    <Badge className={`border-0 ${className}`} title="Unread chat messages">
      {label}
    </Badge>
  );
}
