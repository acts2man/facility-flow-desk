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
  const { user } = useAuth();
  const isAdmin = useSupportAdmin();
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

  // The ticket the admin is currently viewing. When an incoming message belongs
  // to it, we skip the toast (the open thread updates itself + marks it seen).
  const activeTicketRef = useRef(null);
  const setActiveTicket = useCallback((ticketId) => {
    activeTicketRef.current = ticketId || null;
  }, []);

  // Re-pull the admin unread count for the EFFECTIVE viewed user — `userId` is
  // AuthContext's effective identity (the impersonated user while impersonating,
  // the authenticated user otherwise).
  //
  // Computed client-side rather than via the get_admin_unread_support_count RPC:
  // that RPC resolves the admin from auth.uid(), which stays the ACTING user
  // during (client-side) impersonation and would surface the impersonator's
  // queue on the viewed user's badge. This mirrors the RPC's logic exactly, so
  // when not impersonating (effective === auth.uid()) the result is identical.
  // Count-only; RLS is untouched (the support tables are authenticated-all).
  // Best-effort — quiet on failure.
  const refreshUnread = useCallback(async () => {
    const forUser = userId;
    if (!isAdmin || !forUser) {
      setUnreadCount(0);
      return;
    }
    // Only write if `forUser` is still the viewed identity — drop results from a
    // refresh that was superseded by an impersonation switch mid-flight.
    const commit = (n) => {
      if (userIdRef.current === forUser) setUnreadCount(n);
    };
    try {
      // The default admin owns unassigned tickets (mirrors the RPC's
      // support_default_admin_id branch).
      const { data: cfg } = await supabase
        .from("app_config")
        .select("value")
        .eq("key", "support_default_admin_id")
        .maybeSingle();
      const defaultAdminId = cfg?.value || null;
      const isDefaultAdmin = !!defaultAdminId && String(defaultAdminId) === String(forUser);

      // Tickets this admin owns: assigned_to = me, plus unassigned ones when I'm
      // the default admin. Archived tickets never count.
      let ticketQuery = supabase
        .from("support_ticket")
        .select("id")
        .is("archived_at", null);
      ticketQuery = isDefaultAdmin
        ? ticketQuery.or(`assigned_to.eq.${forUser},assigned_to.is.null`)
        : ticketQuery.eq("assigned_to", forUser);
      const { data: myTickets, error: tErr } = await ticketQuery;
      if (tErr) throw tErr;
      const ticketIds = (myTickets || []).map((t) => t.id);
      if (ticketIds.length === 0) {
        commit(0);
        return;
      }

      // When this admin identity last saw each of those tickets.
      const { data: seenRows, error: sErr } = await supabase
        .from("ticket_seen")
        .select("ticket_id,last_seen_at")
        .eq("user_id", forUser)
        .in("ticket_id", ticketIds);
      if (sErr) throw sErr;
      const seenAt = new Map();
      (seenRows || []).forEach((r) => seenAt.set(r.ticket_id, r.last_seen_at));

      // Reporter messages on those tickets. A ticket is unread when it has at
      // least one such message newer than this admin's last_seen_at (or ever,
      // if never seen).
      const { data: msgs, error: mErr } = await supabase
        .from("ticket_message")
        .select("ticket_id,created_at")
        .in("ticket_id", ticketIds)
        .eq("author_kind", "user")
        .eq("is_internal", false);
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
      console.warn("admin support unread count refresh failed", e);
    }
  }, [isAdmin, userId]);

  // Mark a ticket seen for the current user, then refresh the admin badge.
  // Called from the ticket detail view when an admin opens / reads a ticket.
  const markSeen = useCallback(
    async (ticketId) => {
      if (!ticketId || !isAdmin) return;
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
    [isAdmin, refreshUnread]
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

  // Initial load + Realtime subscription, keyed on the signed-in admin.
  useEffect(() => {
    if (!userId || !isAdmin) {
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
  }, [userId, isAdmin, refreshUnread]);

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
  const { unreadCount } = useSupportAdminNotifications();
  if (!isAdmin || !unreadCount || unreadCount <= 0) return null;
  return (
    <Badge className="text-xs border-0 ml-auto bg-blue-100 text-blue-700">
      {unreadCount > 99 ? "99+" : unreadCount}
    </Badge>
  );
}
