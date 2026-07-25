// Support ticket real-time notifications — ADMIN side.
//
// The admin counterpart to SupportNotificationsProvider. Mounted once at the
// layout level (same spot as the reporter provider) so a single Realtime
// subscription runs app-wide for the signed-in admin. When a reporter posts a
// message (new ticket or a reply) on a ticket routed to this admin
// (ticket_message.route_to = the assigned admin, or the default admin when
// unassigned), this provider:
//   • slides in a toast with a "View" action that deep-links to the ticket, and
//   • bumps an admin unread count exposed via context so the "Help & Support"
//     sidebar item can render a numeric badge for admins.
//
// Only active for admins (useSupportAdmin). Everything is best-effort: a failed
// RPC or a dropped Realtime channel is swallowed (console.warn only) and must
// never crash the app.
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

const SupportAdminNotificationsContext = createContext(null);

// Safe default so consumers never throw when rendered outside the provider —
// they see zero unread and no-op actions.
const DEFAULT_CTX = {
  unreadCount: 0,
  refreshUnread: () => {},
  markSeen: () => {},
  setActiveTicket: () => {},
};

export function useSupportAdminNotifications() {
  return useContext(SupportAdminNotificationsContext) || DEFAULT_CTX;
}

export function SupportAdminNotificationsProvider({ children }) {
  const { user, isImpersonating } = useAuth();
  const isAdmin = useSupportAdmin();
  const userId = user?.id || null;
  const navigate = useNavigate();
  const { toast } = useToast();

  // The admin-queue count comes from get_admin_unread_support_count(), which
  // resolves the admin server-side via auth.uid(). During impersonation auth.uid()
  // is the REAL logged-in admin (the impersonator), NOT the viewed user — so this
  // count belongs to the impersonator and must never be painted onto the viewed
  // identity. Treat "admin badge active" as admin AND not impersonating; while
  // impersonating we suppress it and the reporter badge (keyed on the viewed
  // user's own tickets) takes over instead.
  const adminBadgeActive = isAdmin && !isImpersonating;

  const [unreadCount, setUnreadCount] = useState(0);

  // The ticket the admin is currently viewing. When an incoming message belongs
  // to it, we skip the toast (the open thread updates itself + marks it seen).
  const activeTicketRef = useRef(null);
  const setActiveTicket = useCallback((ticketId) => {
    activeTicketRef.current = ticketId || null;
  }, []);

  // Re-pull the admin unread count. The RPC resolves the current admin
  // server-side via auth.uid(), so it needs no argument. Best-effort.
  const refreshUnread = useCallback(async () => {
    if (!adminBadgeActive) {
      setUnreadCount(0);
      return;
    }
    try {
      const { data, error } = await supabase.rpc("get_admin_unread_support_count");
      if (error) throw error;
      setUnreadCount(typeof data === "number" ? data : Number(data) || 0);
    } catch (e) {
      console.warn("admin support unread count refresh failed", e);
    }
  }, [adminBadgeActive]);

  // Mark a ticket seen for the current user, then refresh the admin badge.
  // Called from the ticket detail view when an admin opens / reads a ticket.
  const markSeen = useCallback(
    async (ticketId) => {
      if (!ticketId || !adminBadgeActive) return;
      try {
        const { error } = await supabase.rpc("mark_ticket_seen", {
          p_ticket_id: ticketId,
        });
        if (error) throw error;
      } catch (e) {
        console.warn("admin support mark_ticket_seen failed", e);
      }
      refreshUnread();
    },
    [adminBadgeActive, refreshUnread]
  );

  // Stable refs so the Realtime handler doesn't force a re-subscribe when
  // navigate/toast/refresh identities change.
  const navigateRef = useRef(navigate);
  const toastRef = useRef(toast);
  const refreshRef = useRef(refreshUnread);
  useEffect(() => {
    navigateRef.current = navigate;
    toastRef.current = toast;
    refreshRef.current = refreshUnread;
  }, [navigate, toast, refreshUnread]);

  // Initial load + Realtime subscription, keyed on the signed-in admin. Inactive
  // while impersonating (adminBadgeActive) so the impersonator's queue is never
  // subscribed or counted under a viewed identity.
  useEffect(() => {
    if (!userId || !adminBadgeActive) {
      setUnreadCount(0);
      return undefined;
    }

    // Seed the badge.
    refreshUnread();

    const handleInsert = (payload) => {
      try {
        const m = payload?.new;
        if (!m) return;
        // Only reporter messages (a new ticket or a reply) — ignore staff/AI/
        // system rows and internal notes.
        if (m.is_internal !== false || m.author_kind !== "user") return;

        // Always refresh the unread badge.
        refreshRef.current?.();

        // Suppress the toast for the ticket already open on screen — that view
        // updates its own thread and marks itself seen.
        if (activeTicketRef.current && activeTicketRef.current === m.ticket_id) {
          return;
        }

        const ticketNumber = m.ticket_number || "a ticket";
        const description =
          typeof m.body === "string" && m.body.trim()
            ? m.body.trim().slice(0, 120)
            : undefined;

        const goToTicket = () => navigateRef.current?.(`/support/${m.ticket_id}`);

        toastRef.current?.({
          title: `New reply on ${ticketNumber}`,
          description,
          action: (
            <ToastAction onClick={goToTicket} className="cursor-pointer">
              View
            </ToastAction>
          ),
        });
      } catch (e) {
        console.warn("admin support notification handler failed", e);
      }
    };

    let channel;
    try {
      channel = supabase
        .channel(`support-admin-${userId}`)
        .on(
          "postgres_changes",
          {
            event: "INSERT",
            schema: "public",
            table: "ticket_message",
            filter: `route_to=eq.${userId}`,
          },
          handleInsert
        )
        .subscribe();
    } catch (e) {
      console.warn("admin support realtime subscribe failed", e);
    }

    return () => {
      if (channel) {
        try {
          supabase.removeChannel(channel);
        } catch (e) {
          console.warn("admin support realtime cleanup failed", e);
        }
      }
    };
  }, [userId, adminBadgeActive, refreshUnread]);

  const value = {
    unreadCount,
    refreshUnread,
    markSeen,
    setActiveTicket,
  };

  return (
    <SupportAdminNotificationsContext.Provider value={value}>
      {children}
    </SupportAdminNotificationsContext.Provider>
  );
}

/**
 * Numeric admin-unread badge for the "Help & Support" / "Manage Queue" nav item.
 * Renders only for admins, and nothing when there's no unread. Mirrors the
 * reporter SupportNavBadge styling.
 */
export function SupportAdminNavBadge() {
  const isAdmin = useSupportAdmin();
  const { isImpersonating } = useAuth();
  const { unreadCount } = useSupportAdminNotifications();
  // Never render the auth.uid()-based admin queue count under a viewed identity
  // (STEP 5): while impersonating, the reporter badge (viewed user's own tickets)
  // is the only Help & Support badge shown.
  if (!isAdmin || isImpersonating || !unreadCount || unreadCount <= 0) return null;
  return (
    <Badge className="text-xs border-0 ml-auto bg-blue-100 text-blue-700">
      {unreadCount > 99 ? "99+" : unreadCount}
    </Badge>
  );
}
