// App-wide "you have new email" alert.
//
// MOUNTED ONCE, in src/components/Layout.jsx, beside the support-notification
// providers — so ONE Realtime subscription serves the whole session whatever
// page the user is on, and an alert reaches someone parked on the Dashboard.
// Nothing here is per-page.
//
// WHAT IT DOES, on an INSERT into public.communication_message:
//   1. ignores anything that is not `direction = 'inbound'`,
//   2. loads that message's thread (one row, by id) to learn inbox_type /
//      department_key / assigned_to / is_junk / is_deleted,
//   3. asks src/lib/newEmailAlerts.js whether to alert — which asks
//      filterThreadsByAccess(), THE SAME rule the Emails page applies to every
//      thread it renders, so this can never announce an inbox the user cannot
//      open, and
//   4. toasts (clickable → opens the thread), chimes unless muted, and counts
//      into the tab title while the tab is hidden.
//
// ACCESS IS DECIDED HERE, IN THE CLIENT, ON PURPOSE. communication_message and
// communication_thread each carry one `authenticated_all` policy whose USING is
// literally `true`, so the database hands every signed-in caller every row and
// Realtime authorises every subscriber for every inbound INSERT. The alert is
// correctly scoped because of step 3; the raw payload is not, and cannot be
// from the client. Narrowing the payload is the RLS review's job.
//
// Everything is best-effort: a failed thread read or a dropped channel is
// swallowed (console.warn, no payload contents) and must never crash the app.
import React, {
  createContext, useContext, useState, useEffect, useCallback, useMemo, useRef,
} from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { useAuth } from "@/lib/AuthContext";
import { toast } from "@/components/ui/use-toast";
import { ToastAction } from "@/components/ui/toast";
import {
  INBOUND_DIRECTION, shouldAlert, canOpenEmailsPage, singleToastContent, batchToastContent,
  createBurstState, pushBurstEvent, tabTitleFor,
  readSoundMuted, writeSoundMuted, readDesktopPopups, writeDesktopPopups,
  readInboxAlertPrefs, writeInboxAlertPrefs, setInboxAlertPref,
  accessibleInboxEntries, inboxAlertEnabled, NEW_EMAIL_COUNTS_QUERY_KEY,
} from "@/lib/newEmailAlerts";
import { playChimeUnlessMuted, installChimePriming } from "@/lib/newEmailChime";
import {
  INTERNAL_DIRECTION, shouldAlertChat, chatOpenPath, CHAT_ALERT_TITLE, CHAT_ALERT_BODY, CHAT_DESKTOP_TAG,
} from "@/lib/chatAlerts";
import { CHAT_UNREAD_QUERY_KEY } from "@/lib/chatUnread";

const Ctx = createContext(null);

// Safe default so the Emails-page control never throws if it somehow renders
// outside the provider: it simply shows an unmuted bell that does nothing.
const DEFAULT_CTX = {
  soundMuted: false,
  toggleSound: () => {},
  desktopPopups: false,
  popupPermission: "default",
  enableDesktopPopups: () => {},
  setActiveThread: () => {},
  inboxEntries: [],
  inboxPrefs: {},
  isInboxAlerting: () => true,
  toggleInbox: () => {},
};

export function useNewEmailNotifications() {
  return useContext(Ctx) || DEFAULT_CTX;
}

export function NewEmailNotificationsProvider({ children }) {
  // EFFECTIVE identity (user / functionalRole) — the same pair
  // Communications.jsx hands filterThreadsByAccess, so "view as" alerts for
  // what the viewed user's inbox shows. actualUser is the real human at the
  // keyboard and owns the per-person sound/popup preference.
  const {
    user, actualUser, functionalRole, additionalRoles = [], tabAccess = [], isAuthReady,
  } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // The standalone toast() function, NOT useToast(): the hook subscribes this
  // provider to toast state, and since it wraps the whole shell that would
  // re-render the entire app on every toast in the CRM.

  const prefUserId = actualUser?.id || null;
  const [soundMuted, setSoundMuted] = useState(false);
  // Only the boxes this person has actually changed; everything else falls back
  // to the entry's default (workforce off, the rest on).
  const [inboxPrefs, setInboxPrefs] = useState({});
  const [desktopPopups, setDesktopPopups] = useState(false);
  const [popupPermission, setPopupPermission] = useState(
    typeof Notification !== "undefined" ? Notification.permission : "unsupported",
  );

  // Load this person's remembered preferences (and reload them if the real
  // login changes).
  useEffect(() => {
    setSoundMuted(readSoundMuted(prefUserId));
    setDesktopPopups(readDesktopPopups(prefUserId));
    setInboxPrefs(readInboxAlertPrefs(prefUserId));
  }, [prefUserId]);

  const toggleSound = useCallback(() => {
    setSoundMuted((was) => {
      const next = !was;
      writeSoundMuted(prefUserId, next);
      return next;
    });
  }, [prefUserId]);

  const toggleInbox = useCallback((key) => {
    setInboxPrefs((was) => {
      const next = setInboxAlertPref(was, key, !inboxAlertEnabled(key, was));
      writeInboxAlertPrefs(prefUserId, next);
      return next;
    });
  }, [prefUserId]);

  const enableDesktopPopups = useCallback(async () => {
    if (typeof Notification === "undefined") {
      setPopupPermission("unsupported");
      return "unsupported";
    }
    // Already decided: granted → just remember the choice; denied → the browser
    // will not ask again, so say so rather than silently doing nothing.
    if (Notification.permission === "granted") {
      setPopupPermission("granted");
      setDesktopPopups(true);
      writeDesktopPopups(prefUserId, true);
      return "granted";
    }
    if (Notification.permission === "denied") {
      setPopupPermission("denied");
      return "denied";
    }
    let result = "default";
    try {
      result = await Notification.requestPermission();
    } catch {
      result = "denied";
    }
    setPopupPermission(result);
    const granted = result === "granted";
    setDesktopPopups(granted);
    writeDesktopPopups(prefUserId, granted);
    return result;
  }, [prefUserId]);

  // The thread currently open in the reading pane, reported by the Emails page.
  // A message on this thread raises no alert — the open thread refreshes itself.
  const activeThreadRef = useRef(null);
  const setActiveThread = useCallback((threadId) => {
    activeThreadRef.current = threadId || null;
  }, []);

  // ── Tab title while the tab is hidden ─────────────────────────────────────
  // The base title is captured when counting starts and restored on focus, so
  // whatever the app had set is never lost.
  const unseenRef = useRef(0);
  const baseTitleRef = useRef(null);

  const applyTabTitle = useCallback(() => {
    if (typeof document === "undefined") return;
    const n = unseenRef.current;
    if (n <= 0) {
      if (baseTitleRef.current !== null) {
        document.title = baseTitleRef.current;
        baseTitleRef.current = null;
      }
      return;
    }
    if (baseTitleRef.current === null) baseTitleRef.current = document.title;
    document.title = tabTitleFor(n, baseTitleRef.current);
  }, []);

  const resetUnseen = useCallback(() => {
    unseenRef.current = 0;
    applyTabTitle();
  }, [applyTabTitle]);

  useEffect(() => {
    if (typeof document === "undefined") return undefined;
    const onVisible = () => { if (!document.hidden) resetUnseen(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [resetUnseen]);

  // Restore the title if this provider unmounts (logout) while counting.
  useEffect(() => () => {
    if (typeof document !== "undefined" && baseTitleRef.current !== null) {
      document.title = baseTitleRef.current;
      baseTitleRef.current = null;
    }
  }, []);

  // Audio needs a user gesture before it may make a sound. Prime the context on
  // pointerdown / pointerup / touchend / click / keydown (Android Chrome only
  // accepts the release, not pointerdown) and stop listening only once the audio
  // context actually reports "running".
  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    return installChimePriming(window);
  }, []);

  // Stable refs so the Realtime handler never forces a re-subscribe when a
  // callback identity changes (the subscription is keyed on identity only).
  const navigateRef = useRef(navigate);
  const queryClientRef = useRef(queryClient);
  const mutedRef = useRef(soundMuted);
  const popupsRef = useRef(desktopPopups);
  const inboxPrefsRef = useRef(inboxPrefs);
  // Everything shouldAlert needs about "who is this and what may they open" —
  // the same four values Layout.jsx passes to its own canAccess route gate.
  const identityRef = useRef({ user, functionalRole, additionalRoles, tabAccess });
  useEffect(() => {
    navigateRef.current = navigate;
    queryClientRef.current = queryClient;
    mutedRef.current = soundMuted;
    popupsRef.current = desktopPopups;
    inboxPrefsRef.current = inboxPrefs;
    identityRef.current = { user, functionalRole, additionalRoles, tabAccess };
  }, [navigate, queryClient, soundMuted, desktopPopups, inboxPrefs, user, functionalRole, additionalRoles, tabAccess]);

  // ── Subscription ──────────────────────────────────────────────────────────
  // Keyed on the effective user id + role: a logout (user → null) tears the
  // channel down, and a "view as" switch resubscribes under the viewed scope.
  const userId = user?.id || null;
  // A seat that cannot open the Emails page is never alerted, so it does not
  // subscribe at all — no channel, and no thread read per inbound message.
  // shouldAlert re-checks this per message regardless (it is the rule, this is
  // only the optimisation).
  const mayOpenEmails = canOpenEmailsPage({ user, functionalRole, additionalRoles, tabAccess });
  useEffect(() => {
    if (!isAuthReady || !userId || !mayOpenEmails) return undefined;

    const burst = { current: createBurstState() };
    const batchToast = { current: null };
    let cancelled = false;

    const announce = (message, thread) => {
      const now = Date.now();
      const { state, action } = pushBurstEvent(burst.current, now);
      burst.current = state;

      const openThread = () =>
        navigateRef.current?.(
          `/communications?tab=conversations&thread=${encodeURIComponent(message.thread_id)}`,
        );

      if (action.kind === "single") {
        batchToast.current = null;
        const { title, description } = singleToastContent(message, thread);
        toast({
          title,
          description,
          action: (
            <ToastAction onClick={openThread} className="cursor-pointer">
              Open
            </ToastAction>
          ),
        });
      } else {
        // Burst: one toast carrying the running count, updated in place rather
        // than stacking a toast per message.
        const { title, description } = batchToastContent(action.count);
        if (action.firstOfBatch || !batchToast.current) {
          batchToast.current = toast({
            title,
            description,
            action: (
              <ToastAction
                onClick={() => navigateRef.current?.("/communications?tab=conversations")}
                className="cursor-pointer"
              >
                Open
              </ToastAction>
            ),
          });
        } else {
          batchToast.current.update?.({ id: batchToast.current.id, title, description });
        }
      }

      // One chime per TOAST, not per message: a burst that collapses into a
      // single toast must not machine-gun the room.
      const chimeWorthy = action.kind === "single" || action.firstOfBatch;
      if (chimeWorthy) playChimeUnlessMuted(mutedRef.current);

      // Desktop popup: only when this person asked for it AND the browser
      // granted permission. Body text is deliberately not included.
      if (popupsRef.current && typeof Notification !== "undefined" && Notification.permission === "granted") {
        try {
          const { title, description } = action.kind === "single"
            ? singleToastContent(message, thread)
            : batchToastContent(action.count);
          // Tagged per thread for a single message (two senders show as two
          // popups) and with one fixed tag for a burst, so the OS replaces the
          // running count in place instead of stacking it.
          const tag = action.kind === "single"
            ? `crm-email-${message.thread_id}`
            : "crm-email-burst";
          const n = new Notification(title, { body: description, tag });
          n.onclick = () => {
            try { window.focus(); } catch { /* ignore */ }
            openThread();
            n.close();
          };
        } catch {
          /* popups unavailable — the toast and chime already fired */
        }
      }

      if (typeof document !== "undefined" && document.hidden) {
        unseenRef.current += 1;
        applyTabTitle();
      }

      // Refresh the Emails page's thread queries. Without this the toast can
      // land before the page's own 20s poll, and the deep-link handler in
      // Communications.jsx looks the thread up in `allThreads` — so clicking
      // the toast for a BRAND-NEW thread would open the inbox with nothing
      // selected. Keyed by prefix because each scope has its own query
      // ("comm-threads-personal", "-team-multi", "-workforce", "-internal",
      // "-main", "-sent"); harmless no-op when the page is not mounted.
      try {
        queryClientRef.current?.invalidateQueries({
          predicate: (q) =>
            typeof q.queryKey?.[0] === "string" && q.queryKey[0].startsWith("comm-threads-"),
        });
      } catch {
        /* a failed refresh must not swallow the alert that already fired */
      }
    };

    const handleInsert = async (payload) => {
      try {
        const message = payload?.new;
        if (!message || message.direction !== INBOUND_DIRECTION) return;
        if (!message.thread_id) return;
        // Cheap pre-check before the round trip: a thread already open raises
        // nothing, so do not fetch it.
        if (activeThreadRef.current && String(activeThreadRef.current) === String(message.thread_id)) return;

        const { data: thread, error } = await supabase
          .from("communication_thread")
          .select("id,inbox_type,department_key,department_inbox_id,source_channel,assigned_to,subject,notes,is_junk,is_deleted")
          .eq("id", message.thread_id)
          .maybeSingle();
        if (error) throw error;
        if (cancelled) return;

        const id = identityRef.current;
        const verdict = shouldAlert({
          message,
          thread,
          user: id.user,
          functionalRole: id.functionalRole,
          additionalRoles: id.additionalRoles,
          tabAccess: id.tabAccess,
          activeThreadId: activeThreadRef.current,
          inboxPrefs: inboxPrefsRef.current,
        });
        if (!verdict.alert) return;
        // Refresh the Communications menu badge right away.
        queryClientRef.current?.invalidateQueries({ queryKey: [NEW_EMAIL_COUNTS_QUERY_KEY] });
        announce(message, thread);
      } catch (e) {
        // Never log the payload: it carries message bodies.
        console.warn("new-email alert handler failed", e?.message || e);
      }
    };

    let channel;
    // Reconnect: supabase-js retries the socket itself, but a channel can come
    // back CHANNEL_ERROR / TIMED_OUT after a sleep or a network blip. Rejoin on
    // a backoff rather than going quiet for the rest of the session.
    let retry = null;
    let attempts = 0;

    const subscribe = () => {
      if (cancelled) return;
      try {
        channel = supabase
          .channel(`comm-inbound-${userId}`)
          .on(
            "postgres_changes",
            {
              event: "INSERT",
              schema: "public",
              table: "communication_message",
              // Server-side narrowing to inbound only; the handler re-checks.
              filter: `direction=eq.${INBOUND_DIRECTION}`,
            },
            handleInsert,
          )
          .subscribe((status) => {
            if (status === "SUBSCRIBED") { attempts = 0; return; }
            if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
              if (cancelled) return;
              // Exponential backoff, capped at 30s.
              const delay = Math.min(30000, 1000 * 2 ** Math.min(attempts, 5));
              attempts += 1;
              clearTimeout(retry);
              retry = setTimeout(() => {
                try { if (channel) supabase.removeChannel(channel); } catch { /* ignore */ }
                channel = null;
                subscribe();
              }, delay);
            }
          });
      } catch (e) {
        console.warn("new-email realtime subscribe failed", e?.message || e);
      }
    };

    subscribe();

    return () => {
      cancelled = true;
      clearTimeout(retry);
      if (channel) {
        try { supabase.removeChannel(channel); } catch (e) { console.warn("new-email realtime cleanup failed", e?.message || e); }
      }
    };
  }, [isAuthReady, userId, mayOpenEmails, applyTabTitle]);

  // ── Internal Chat, live ────────────────────────────────────────────────────
  // A chat message addressed to this person refreshes the chat list, the open thread and the unread badge at once
  // (no refresh, no waiting for a poll) and raises the same pop-up / chime / desktop notification the email alert uses.
  // The text is generic: no name, no resident, no message text. Participation is decided by isInternalParticipant().
  useEffect(() => {
    if (!isAuthReady || !userId) return undefined;
    let cancelled = false;
    let channel;
    let retry = null;
    let attempts = 0;

    const handleChat = async (payload) => {
      try {
        const message = payload?.new;
        if (!message || message.direction !== INTERNAL_DIRECTION || !message.thread_id) return;
        const { data: thread, error } = await supabase
          .from("communication_thread")
          .select("id,inbox_type,department_key,source_channel,assigned_to,notes")
          .eq("id", message.thread_id)
          .maybeSingle();
        if (error) throw error;
        if (cancelled || !thread) return;
        const qc = queryClientRef.current;
        const who = identityRef.current.user;
        const hidden = typeof document !== "undefined" && document.hidden;
        const mine = shouldAlertChat({ message, thread, user: who, activeThreadId: null, tabHidden: hidden });
        if (!mine) return;
        // refresh everything that shows chat, whether or not a pop-up follows
        qc?.invalidateQueries({ queryKey: [CHAT_UNREAD_QUERY_KEY] });
        qc?.invalidateQueries({ queryKey: ["comm-threads-internal"] });
        qc?.invalidateQueries({ queryKey: ["thread-messages", String(message.thread_id)] });
        qc?.invalidateQueries({ queryKey: ["thread-messages", message.thread_id] });
        if (!shouldAlertChat({ message, thread, user: who, activeThreadId: activeThreadRef.current, tabHidden: hidden })) return;
        const open = () => navigateRef.current?.(chatOpenPath(message.thread_id));
        toast({
          title: CHAT_ALERT_TITLE,
          description: CHAT_ALERT_BODY,
          action: <ToastAction onClick={open} className="cursor-pointer">Open</ToastAction>,
        });
        playChimeUnlessMuted(mutedRef.current);
        if (popupsRef.current && typeof Notification !== "undefined" && Notification.permission === "granted") {
          try {
            const n = new Notification(CHAT_ALERT_TITLE, { body: CHAT_ALERT_BODY, tag: CHAT_DESKTOP_TAG });
            n.onclick = () => {
              try { window.focus(); } catch { /* ignore */ }
              open();
              n.close();
            };
          } catch { /* popups unavailable: the toast and chime already fired */ }
        }
        if (hidden) { unseenRef.current += 1; applyTabTitle(); }
      } catch (e) {
        console.warn("chat alert handler failed", e?.message || e);
      }
    };

    const subscribe = () => {
      if (cancelled) return;
      try {
        channel = supabase
          .channel(`comm-internal-${userId}`)
          .on("postgres_changes",
            { event: "INSERT", schema: "public", table: "communication_message", filter: `direction=eq.${INTERNAL_DIRECTION}` },
            handleChat)
          .subscribe((status) => {
            if (status === "SUBSCRIBED") { attempts = 0; return; }
            if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
              if (cancelled) return;
              const delay = Math.min(30000, 1000 * 2 ** Math.min(attempts, 5));
              attempts += 1;
              clearTimeout(retry);
              retry = setTimeout(() => {
                try { if (channel) supabase.removeChannel(channel); } catch { /* ignore */ }
                channel = null;
                subscribe();
              }, delay);
            }
          });
      } catch (e) {
        console.warn("chat realtime subscribe failed", e?.message || e);
      }
    };
    subscribe();
    return () => {
      cancelled = true;
      clearTimeout(retry);
      if (channel) { try { supabase.removeChannel(channel); } catch { /* ignore */ } }
    };
  }, [isAuthReady, userId, applyTabTitle]);

  // The checkboxes to offer: only inboxes this person can actually reach,
  // decided by the same access rules as the alert itself.
  const inboxEntries = useMemo(
    () => accessibleInboxEntries({ user, functionalRole, additionalRoles, tabAccess }),
    [user, functionalRole, additionalRoles, tabAccess],
  );

  const isInboxAlerting = useCallback(
    (key) => inboxAlertEnabled(key, inboxPrefs),
    [inboxPrefs],
  );

  const value = {
    soundMuted,
    toggleSound,
    desktopPopups,
    popupPermission,
    enableDesktopPopups,
    setActiveThread,
    inboxEntries,
    inboxPrefs,
    isInboxAlerting,
    toggleInbox,
  };

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
