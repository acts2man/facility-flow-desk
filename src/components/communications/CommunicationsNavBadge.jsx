import React, { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { supabase } from "@/lib/supabaseClient";
import { useAuth } from "@/lib/AuthContext";
import { useNewEmailNotifications } from "@/components/communications/NewEmailNotificationsProvider";
import {
  COMMUNICATIONS_PATH, NEW_EMAIL_COUNTS_QUERY_KEY, canOpenEmailsPage,
  readEmailsLastSeen, writeEmailsLastSeen, newEmailBadgeTotal, newEmailBadgeLabel,
} from "@/lib/newEmailAlerts";

/**
 * CommunicationsNavBadge
 * Red count on the Communications menu: email threads with something new since
 * this person last opened the Emails page, that they have not opened yet.
 *
 * - Shown only to a seat that can open the Emails page (Layout's own gate), and
 *   not while "view as" is on: the database counts for the REAL login.
 * - Hidden at zero and while the Emails page is open; opening it resets the
 *   "since" time, so the badge clears.
 * - Only inboxes left ticked in the email alert checklist count.
 * - Refreshes every minute, and at once when the new-email alert fires.
 */
export default function CommunicationsNavBadge() {
  const { actualUser, user, functionalRole, additionalRoles = [], tabAccess = [], isImpersonating } = useAuth();
  const { inboxPrefs } = useNewEmailNotifications();
  const location = useLocation();
  const userId = actualUser?.id || null;
  const onEmails = location?.pathname === COMMUNICATIONS_PATH;
  const allowed = !!userId && !isImpersonating
    && canOpenEmailsPage({ user, functionalRole, additionalRoles, tabAccess });

  const [since, setSince] = useState(() => readEmailsLastSeen(userId));

  useEffect(() => {
    if (!userId) return;
    let seen = readEmailsLastSeen(userId);
    if (!seen || onEmails) {
      // First time (nothing stored), or the Emails page is open: start counting from now.
      seen = new Date().toISOString();
      writeEmailsLastSeen(userId, seen);
    }
    setSince(seen);
    if (!onEmails) return undefined;
    // Keep "last seen" moving while the page stays open.
    const t = setInterval(() => {
      const now = new Date().toISOString();
      writeEmailsLastSeen(userId, now);
      setSince(now);
    }, 60 * 1000);
    return () => clearInterval(t);
  }, [userId, onEmails]);

  const { data: rows = [] } = useQuery({
    queryKey: [NEW_EMAIL_COUNTS_QUERY_KEY, userId, since],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("communication_new_email_counts", { p_since: since });
      if (error) throw error;
      return Array.isArray(data) ? data : [];
    },
    enabled: allowed && !!since && !onEmails,
    refetchInterval: 60 * 1000,
    staleTime: 30 * 1000,
    retry: false,
  });

  if (!allowed || onEmails) return null;
  const label = newEmailBadgeLabel(newEmailBadgeTotal(rows, inboxPrefs));
  if (!label) return null;
  return (
    <Badge
      className="text-xs border-0 ml-auto bg-red-100 text-red-700"
      title="New emails since you last opened Emails"
    >
      {label}
    </Badge>
  );
}
