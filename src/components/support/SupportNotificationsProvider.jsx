// Support ticket real-time notifications.
//
// Mounted once at the layout level (same place as the AI assistant provider) so
// a single Realtime subscription runs app-wide for the signed-in reporter. When
// support staff (or an automated system message) responds to one of the current
// user's tickets, this provider:
//   • slides in a toast with a "View" action that deep-links to the ticket, and
//   • bumps an unread count exposed via context so the "Help & Support" sidebar
//     item can render a numeric badge.
//
// Everything here is best-effort: a failed RPC or a dropped Realtime channel is
// swallowed (console.warn only) and must never crash the app. It does NOT touch
// the AI assistant panel — ticket replies live in the ticket thread.
import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
} from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/lib/supabaseClient";
import { useAuth } from "@/lib/AuthContext";
import { useToast } from "@/components/ui/use-toast";
import { ToastAction } from "@/components/ui/toast";
import { Badge } from "@/components/ui/badge";
import { useSupportAdmin } from "./supportAdmin";

const SupportNotificationsContext = createContext(null);

// Safe default so consumers (e.g. the sidebar badge) never throw if they render
// outside the provider — they simply see zero unread and no-op actions.
const DEFAULT_CTX = {
  unreadCount: 0,
  refreshUnread: () => {},
  markSeen: () => {},
  setActiveTicket: () => {},
};

export function useSupportNotifications() {
  return useContext(SupportNotificationsContext) || DEFAULT_CTX;
}

export function SupportNotificationsProvider({ children }) {
  const { user } = useAuth();
  const userId = user?.id || null;
  const navigate = useNavigate();
  const { toast } = useToast();

  const [unreadCount, setUnreadCount] = useState(0);

  // Always holds the CURRENTLY viewed user id. refreshUnread compares against
  // this before committing, so a query that resolves after an impersonation
  // switch can never write a prior user's count onto the current badge.
  const userIdRef = useRef(userId);
  useEffect(() => {
    userIdRef.current = userId;
  }, [userId]);

  // The ticket the reporter is currently looking at. When an incoming message
  // belongs to it, we skip the toast (the open thread updates itself + marks it
  // seen) so the user isn't toasted about the reply they're already reading.
  const activeTicketRef = useRef(null);
  const setActiveTicket = useCallback((ticketId) => {
    activeTicketRef.current = ticketId || null;
  }, []);

  // Re-pull the unread count. Scoped to the signed-in reporter: it counts ONLY
  // the user's OWN tickets (reporter_id = current user) that carry a
  // reporter-facing message (staff/system, non-internal) newer than the user's
  // own `ticket_seen.last_seen_at` for that ticket. A user who has reported no
  // tickets therefore always resolves to 0 → no badge. Best-effort — quiet on
  // failure. (Computed client-side so the badge can never surface tickets the
  // user does not own; RLS/permissions are untouched — this is COUNT-only.)
  const refreshUnread = useCallback(async () => {
    const forUser = userId;
    if (!forUser) {
      setUnreadCount(0);
      return;
    }
    // Only write if `forUser` is still the viewed identity — drop results from a
    // refresh that was superseded by an impersonation switch mid-flight.
    const commit = (n) => {
      if (userIdRef.current === forUser) setUnreadCount(n);
    };
    try {
      // 1) The user's own tickets. No owned tickets → nothing to count.
      const { data: myTickets, error: tErr } = await supabase
        .from("support_ticket")
        .select("id")
        .eq("reporter_id", forUser);
      if (tErr) throw tErr;
      const ticketIds = (myTickets || []).map((t) => t.id);
      if (ticketIds.length === 0) {
        commit(0);
        return;
      }

      // 2) When the user last saw each of their own tickets.
      const { data: seenRows, error: sErr } = await supabase
        .from("ticket_seen")
        .select("ticket_id,last_seen_at")
        .eq("user_id", forUser)
        .in("ticket_id", ticketIds);
      if (sErr) throw sErr;
      const seenAt = new Map();
      (seenRows || []).forEach((r) => seenAt.set(r.ticket_id, r.last_seen_at));

      // 3) Reporter-facing messages on those tickets. A ticket is "unread" when
      // it has at least one such message created after the user's last_seen_at
      // (or ever, if the user has never opened it).
      const { data: msgs, error: mErr } = await supabase
        .from("ticket_message")
        .select("ticket_id,created_at")
        .in("ticket_id", ticketIds)
        .eq("is_internal", false)
        .in("author_kind", ["staff", "system"]);
      if (mErr) throw mErr;

      const unread = new Set();
      (msgs || []).forEach((m) => {
        const seen = seenAt.get(m.ticket_id);
        if (!seen || new Date(m.created_at) > new Date(seen)) {
          unread.add(m.ticket_id);
        }
      });
      commit(unread.size);
    } catch (e) {
      console.warn("support unread count refresh failed", e);
    }
  }, [userId]);

  // Mark a ticket seen for the current user, then refresh the badge. Called from
  // the ticket detail view when the reporter opens / is actively reading it.
  const markSeen = useCallback(
    async (ticketId) => {
      if (!ticketId) return;
      try {
        const { error } = await supabase.rpc("mark_ticket_seen", {
          p_ticket_id: ticketId,
        });
        if (error) throw error;
      } catch (e) {
        console.warn("support mark_ticket_seen failed", e);
      }
      // Refresh regardless — the count may have shifted from other tickets.
      refreshUnread();
    },
    [refreshUnread]
  );

  // Keep stable refs so the Realtime handler doesn't force a re-subscribe when
  // navigate/toast/refresh identities change.
  const navigateRef = useRef(navigate);
  const toastRef = useRef(toast);
  const refreshRef = useRef(refreshUnread);
  useEffect(() => {
    navigateRef.current = navigate;
    toastRef.current = toast;
    refreshRef.current = refreshUnread;
  }, [navigate, toast, refreshUnread]);

  // Initial load + Realtime subscription, keyed on the signed-in user.
  useEffect(() => {
    if (!userId) {
      setUnreadCount(0);
      return undefined;
    }

    // Clear immediately on identity change so a prior (e.g. just-impersonated)
    // user's count never lingers while the fresh count loads. Seed the badge.
    setUnreadCount(0);
    refreshUnread();

    const handleInsert = (payload) => {
      try {
        const m = payload?.new;
        if (!m) return;
        // Only staff replies and system status lines that the reporter is meant
        // to see. Ignore the reporter's own messages, AI rows, and internal notes.
        const isReporterFacing =
          m.is_internal === false &&
          (m.author_kind === "staff" || m.author_kind === "system");
        if (!isReporterFacing) return;

        // Always refresh the unread badge.
        refreshRef.current?.();

        // Suppress the toast for the ticket already open on screen — that view
        // updates its own thread and marks itself seen.
        if (activeTicketRef.current && activeTicketRef.current === m.ticket_id) {
          return;
        }

        const ticketNumber = m.ticket_number || "your ticket";
        const isStatusChange =
          m.author_kind === "system" && m.kind === "status_change";
        const title = isStatusChange
          ? `${ticketNumber} updated`
          : `New reply on ${ticketNumber}`;
        const description =
          typeof m.body === "string" && m.body.trim()
            ? m.body.trim().slice(0, 120)
            : undefined;

        const goToTicket = () => navigateRef.current?.(`/support/${m.ticket_id}`);

        toastRef.current?.({
          title,
          description,
          // ToastAction renders as a clickable pill; navigating dismisses via
          // route change + the toast's own auto-dismiss.
          action: (
            <ToastAction onClick={goToTicket} className="cursor-pointer">
              View
            </ToastAction>
          ),
        });
      } catch (e) {
        // A malformed payload must never bubble up and break the app.
        console.warn("support notification handler failed", e);
      }
    };

    let channel;
    try {
      channel = supabase
        .channel(`support-reporter-${userId}`)
        .on(
          "postgres_changes",
          {
            event: "INSERT",
            schema: "public",
            table: "ticket_message",
            filter: `reporter_id=eq.${userId}`,
          },
          handleInsert
        )
        .subscribe();
    } catch (e) {
      console.warn("support realtime subscribe failed", e);
    }

    return () => {
      if (channel) {
        try {
          supabase.removeChannel(channel);
        } catch (e) {
          console.warn("support realtime cleanup failed", e);
        }
      }
    };
  }, [userId, refreshUnread]);

  const value = {
    unreadCount,
    refreshUnread,
    markSeen,
    setActiveTicket,
  };

  return (
    <SupportNotificationsContext.Provider value={value}>
      {children}
    </SupportNotificationsContext.Provider>
  );
}

/**
 * Numeric unread badge for the "Help & Support" nav item. Styled to match the
 * Alerts badge (see AlertBadge.jsx). Renders nothing when there's no unread.
 */
export function SupportNavBadge() {
  const isAdmin = useSupportAdmin();
  const { unreadCount } = useSupportNotifications();
  // Admins see the admin-unread badge (SupportAdminNavBadge) instead of the
  // reporter count, so this reporter badge hides for them.
  if (isAdmin) return null;
  if (!unreadCount || unreadCount <= 0) return null;
  return (
    <Badge className="text-xs border-0 ml-auto bg-blue-100 text-blue-700">
      {unreadCount > 99 ? "99+" : unreadCount}
    </Badge>
  );
}
