import { filterAll } from "@/lib/paginatedFetch";
import React, { useState, useEffect, useMemo, useRef } from "react";
import { useSearchParams, useNavigate } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { CHAT_UNREAD_QUERY_KEY } from "@/lib/chatUnread";
import { useAuth } from "@/lib/AuthContext";
import { ChevronLeft } from "lucide-react";
import GHLInboxPanel from "@/components/communications/GHLInboxPanel";
import GHLThreadPanel from "@/components/communications/GHLThreadPanel";
import GHLContactPanel from "@/components/communications/GHLContactPanel";
import NewDirectMessageModal from "@/components/communications/NewDirectMessageModal";
import ComposeEmailModal from "@/components/communications/ComposeEmailModal";
import SignatureEditorModal from "@/components/communications/SignatureEditorModal";
import ContactsTab from "@/components/communications/ContactsTab";
import { isSupervisorAccess, filterThreadsByAccess, isInternalParticipant, getAccessibleDepartments, getWorkforceInboxScope, canSeeWorkforceInboxes } from "@/lib/threadAccess";
import { useNewEmailNotifications } from "@/components/communications/NewEmailNotificationsProvider";
import FolderRail from "@/components/communications/workspace/FolderRail";
import ReadingPaneActionBar from "@/components/communications/workspace/ReadingPaneActionBar";
import ResizeHandle from "@/components/communications/workspace/ResizeHandle";
import { useResizableColumns } from "@/components/communications/workspace/useResizableColumns";
import PopoutCompose from "@/components/communications/workspace/PopoutCompose";
import ThreadComposer from "@/components/communications/composer/ThreadComposer";
import { findThreadDraft, listUserDrafts } from "@/lib/communicationDrafts";
import { useThreadReadState } from "@/hooks/useThreadReadState";
import { usePersistedBoolean } from "@/hooks/usePersistedBoolean";
import { useIsMobile } from "@/hooks/use-mobile";
import { useLlcSenders, findLlcSender, llcInboxLabel, WORKFORCE_DEPARTMENT_KEY } from "@/lib/llcSenders";
import { buildSentScopes, fetchSentThreads, mergeThreadsById } from "@/lib/sentThreads";
import { searchThreadsOnServer } from "@/lib/emailRecipientsApi";
import { useSharedFolders } from "@/components/communications/workspace/SharedFoldersSection";
import { SHARED_FILINGS_KEY, fetchSharedFilings } from "@/lib/sharedFoldersApi";
import { folderPath } from "@/lib/sharedFolders";

// Default column widths (px) for the three-column workspace. Persisted to
// localStorage by useResizableColumns — see comms_layout_widths_v1.
const LAYOUT_DEFAULTS = {
  widths: { folderRail: 220, messageList: 380, contactPanel: 320 },
  collapsed: { folderRail: false, contactPanel: false },
};

const NARROW_BREAKPOINT_PX = 900;

function useViewportNarrow() {
  const [narrow, setNarrow] = useState(() =>
    typeof window !== "undefined" && window.innerWidth < NARROW_BREAKPOINT_PX
  );
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onResize = () => setNarrow(window.innerWidth < NARROW_BREAKPOINT_PX);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return narrow;
}

// chatOnly: the /team-chat page. Internal Chat and nothing else - no mailboxes, folders, contacts, drafts or email compose.
// It is used for seats that may chat but must not see the shared email inboxes (the Administrator Overseer).
export default function Communications({ chatOnly = false } = {}) {
  const { user, actualUser, functionalRole } = useAuth();
  // Suppresses the app-wide new-email alert for the thread on screen.
  const { setActiveThread } = useNewEmailNotifications();
  const qc = useQueryClient();
  const { isThreadUnread, markThreadRead } = useThreadReadState();
  const isSupervisor = !chatOnly && isSupervisorAccess(functionalRole, user?.role);
  // Team inboxes this user may see = their own departments + any role-based
  // grants (accounting_manager / resident_services_coordinator → the four
  // non-admin inboxes; office_manager → all five incl. Admin), with Admin gated
  // to supervisors + office_manager. Drives the sidebar list, the per-inbox
  // fetch, the Sent scopes and the multi-dept vs regular variant — all from the
  // one helper in threadAccess.js. Supervisors fetch everything separately, so
  // their value here is only informational.
  const userDepartments = chatOnly ? [] : getAccessibleDepartments(user, functionalRole);
  // Multi-department view sits between regular and supervisor — same sidebar
  // shape as supervisor but limited to the user's own assigned departments
  // and with no individual-inboxes section.
  const isMultiDept = !isSupervisor && userDepartments.length > 1;

  // ── Regular mode state ──
  const [inboxMode, setInboxMode] = useState(chatOnly ? "internal" : "my");
  // Active custom folder id when inboxMode === "folder" (regular variant).
  const [selectedFolderId, setSelectedFolderId] = useState(null);
  // Active LLC id when inboxMode === "llc" (regular variant). Supervisor /
  // multi-dept carry this on selectedView instead (type "llc", key = llc_id).
  const [selectedLlcId, setSelectedLlcId] = useState(null);

  // LLC "timesheet" inboxes. Only surfaced to users who can access workforce
  // threads: supervisors, the workforce-inbox roles (home_director,
  // compliance_manager — see threadAccess.getWorkforceInboxScope), or anyone
  // whose departments include "workforce". The threads themselves are already
  // access-gated; this just keeps the section out of the sidebar for everyone else.
  const canSeeLlcInboxes = canSeeWorkforceInboxes(functionalRole, user?.role, user);
  const { data: llcSendersRaw = [] } = useLlcSenders(!!user && canSeeLlcInboxes);
  const llcSenders = canSeeLlcInboxes ? llcSendersRaw : [];

  // ── Supervisor / Multi-dept mode state ──
  // selectedView = { type: "my" | "dept" | "user" | "internal" | "contacts" | "trash" | "junk" | "folder", key?, userId?, userEmail?, label? }
  const [selectedView, setSelectedView] = useState({ type: "my" });

  const [selectedThreadId, setSelectedThreadId] = useState(null);
  const [mobileView, setMobileView] = useState("list");
  const [newDMOpen, setNewDMOpen] = useState(false);
  const [composeOpen, setComposeOpen] = useState(false);
  // The folder-rail Filters section shoots a filter request up to GHLInboxPanel
  // via this controlled-tab prop. Internal panel state still wins when the
  // user clicks the in-panel tabs directly.
  const [inboxFilterTab, setInboxFilterTab] = useState("All");
  // Resident/contact panel visibility — toggle lives in the reading-pane
  // action bar so users can reclaim that ~320px when they don't need it.
  // Remembered per browser so a person who hides it keeps the extra width.
  const [contactPanelOpen, setContactPanelOpen] = usePersistedBoolean("comms_contact_panel_open_v1", true);

  // Scoped comms theme (command-center dark / airy light). Lives ONLY on this
  // page's wrapper class — global :root/.dark tokens are untouched. Defaults
  // dark; remembered per-browser via localStorage "comms_theme".
  const [commsTheme, setCommsTheme] = useState(() => (typeof localStorage !== "undefined" && localStorage.getItem("comms_theme")) || "dark");
  useEffect(() => { try { localStorage.setItem("comms_theme", commsTheme); } catch {} }, [commsTheme]);
  const toggleCommsTheme = () => setCommsTheme(t => (t === "dark" ? "light" : "dark"));
  const commsThemeClass = `comms-theme ${commsTheme === "dark" ? "comms-dark" : "comms-light"}`;

  // Email-signature editor. Seeded from the user's saved signature; Save
  // persists via the updateUserSignature route and updates this local copy.
  const [signatureHtml, setSignatureHtml] = useState("");
  useEffect(() => { setSignatureHtml(actualUser?.email_signature || ""); }, [actualUser?.email_signature]);
  const [signatureOpen, setSignatureOpen] = useState(false);

  // Pop-out compose window state. The Outlook-style window opens when the
  // user clicks Reply / Reply All / Forward / New on the active thread.
  // `mode` drives the prefill inside ThreadComposer. `fullScreen` toggles
  // between the floating bottom-right window and the centered overlay.
  // `initialDraft` is the CommunicationDraft we resume from when the user
  // had an in-progress reply for this thread (or null for a fresh open).
  const [composeWindow, setComposeWindow] = useState({ open: false, mode: "reply", fullScreen: false, initialDraft: null });
  const composeRef = useRef(null);
  // Standalone Compose modal prefill — set when the user opens a draft
  // from the Drafts folder that isn't tied to a thread.
  const [composeInitialDraft, setComposeInitialDraft] = useState(null);

  // Drafts folder data. Lives in CommunicationDraft (fully isolated from
  // CommunicationMessage) so this query never touches the thread/message
  // read paths. Ownership uses actualUser per the View As rule.
  const { data: userDrafts = [] } = useQuery({
    queryKey: ["communication-drafts", actualUser?.id],
    queryFn: () => listUserDrafts(actualUser?.id),
    enabled: !!actualUser?.id,
    refetchInterval: 30000,
  });

  // Open the popout for a Reply / Reply All / Forward / New action.
  // Loads any existing draft for (actualUser, selectedThread) BEFORE opening
  // so the composer always mounts with its final initialDraftId. Doing it
  // sequentially avoids a race where the user types during the lookup and
  // the auto-save hook creates a new row that's then orphaned when the
  // existing draft arrives and resets the hook's identity.
  async function openComposeWindow(mode) {
    if (mode === "new" || !selectedThreadId || !actualUser?.id) {
      setComposeWindow(prev => ({ open: true, mode, fullScreen: prev.fullScreen, initialDraft: null }));
      return;
    }
    let existing = null;
    try { existing = await findThreadDraft(actualUser.id, selectedThreadId); } catch { /* swallow */ }
    setComposeWindow(prev => ({ open: true, mode, fullScreen: prev.fullScreen, initialDraft: existing }));
  }

  async function attemptCloseCompose() {
    // Flush any pending debounced save so we don't lose the last few
    // keystrokes when the user closes mid-debounce. Drafts persist, so
    // there's no need for the old discard prompt — closing is always safe.
    try { await composeRef.current?.flushDraft?.(); } catch { /* swallow */ }
    qc.invalidateQueries({ queryKey: ["communication-drafts", actualUser?.id] });
    setComposeWindow(prev => ({ ...prev, open: false, initialDraft: null }));
  }

  function handleSentFromCompose() {
    // Successful send — close the window and let the reading pane re-pull
    // the new message via TanStack Query invalidation done inside the
    // composer's sendMutation.
    setComposeWindow(prev => ({ ...prev, open: false, initialDraft: null }));
    qc.invalidateQueries({ queryKey: ["communication-drafts", actualUser?.id] });
  }

  // Click handler for a row in the Drafts pane. Routes the user to either
  // the thread reply pop-out or the standalone Compose modal depending on
  // whether the draft was attached to a thread.
  async function handleOpenDraft(draft) {
    if (!draft) return;
    if (draft.thread_id) {
      // Switch the active inbox to whatever holds this thread, select it,
      // and open the popout with the draft pre-loaded.
      const target = allThreads.find(t => t.id === draft.thread_id);
      if (target) {
        // Clear the Drafts filter so the thread becomes visible behind the popout.
        setInboxFilterTab("All");
        if (isSupervisor || isMultiDept) {
          if (target.department_key === WORKFORCE_DEPARTMENT_KEY && target.department_inbox_id) {
            setSelectedView({ type: "llc", key: target.department_inbox_id, label: llcInboxLabel(findLlcSender(llcSenders, target.department_inbox_id)) || "Timesheets" });
          } else if (target.inbox_type === "team" && target.department_key) {
            setSelectedView({ type: "dept", key: target.department_key, label: target.department_key.replace(/_/g, " ") });
          } else {
            setSelectedView({ type: "my" });
          }
        } else {
          if (target.department_key === WORKFORCE_DEPARTMENT_KEY && target.department_inbox_id) {
            setSelectedLlcId(target.department_inbox_id);
            setInboxMode("llc");
          } else if (target.inbox_type === "team") setInboxMode("team");
          else setInboxMode("my");
        }
        setSelectedThreadId(target.id);
      }
      setComposeWindow({ open: true, mode: "reply", fullScreen: false, initialDraft: draft });
    } else {
      // Standalone draft → Compose modal pre-filled.
      setComposeInitialDraft(draft);
      setComposeOpen(true);
    }
  }

  // Pop-out compose JSX is identical for desktop and narrow layouts (the
  // window shell adapts via its own internal viewport check). Building it
  // once here keeps both call sites trivial.
  function renderComposePopout(thread) {
    if (!composeWindow.open || !thread) return null;
    const modeLabel = composeWindow.mode === "reply" ? "Reply"
      : composeWindow.mode === "replyAll" ? "Reply All"
      : composeWindow.mode === "forward" ? "Forward"
      : "New message";
    const titleSubject = thread.subject || "(no subject)";
    const titleText = composeWindow.mode === "forward"
      ? `${modeLabel}: ${titleSubject}`
      : composeWindow.mode === "new"
        ? "New message"
        : `${modeLabel}: ${titleSubject}`;
    return (
      <PopoutCompose
        open={composeWindow.open}
        title={titleText}
        fullScreen={composeWindow.fullScreen}
        themeClass={commsThemeClass}
        onToggleFullScreen={() => setComposeWindow(prev => ({ ...prev, fullScreen: !prev.fullScreen }))}
        onAttemptClose={attemptCloseCompose}
      >
        <ThreadComposer
          ref={composeRef}
          thread={thread}
          actionMode={composeWindow.mode}
          onSent={handleSentFromCompose}
          onClose={attemptCloseCompose}
          initialDraft={composeWindow.initialDraft || null}
          signatureHtml={signatureHtml}
        />
      </PopoutCompose>
    );
  }

  const isNarrow = useViewportNarrow();
  const { widths, collapsed, startDrag, toggleCollapsed } = useResizableColumns(LAYOUT_DEFAULTS);
  // Double-click an email: hide the folder list and message list so the reading pane fills the screen.
  const [readingExpanded, setReadingExpanded] = useState(false);
  useEffect(() => {
    if (!readingExpanded) return undefined;
    const onKey = (e) => { if (e.key === "Escape" && !e.defaultPrevented) setReadingExpanded(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [readingExpanded]);

  // Deep-link handler: /communications?thread={threadId} auto-selects that
  // thread and switches the active inbox to wherever it lives.
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const deepLinkThreadId = searchParams.get("thread");

  // Tab deep-link: ?tab=contacts (or other keys) sets the active inbox/view on mount
  useEffect(() => {
    const tab = searchParams.get("tab");
    if (!tab || chatOnly) return;
    if (isSupervisor || isMultiDept) {
      setSelectedView({ type: tab });
    } else {
      setInboxMode(tab);
    }
    // Clear the tab param so refresh doesn't re-trigger
    const next = new URLSearchParams(searchParams);
    next.delete("tab");
    setSearchParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Used to suppress the next view-change reset right after consuming a
  // deep link, so the auto-selected thread isn't immediately cleared.
  const skipNextResetRef = useRef(false);

  // A deep link (?thread=<id>) can point at a thread older than the newest 300/500 the lists below load, or one in Trash / Junk.
  // Fetch that one thread by id and keep it in the pool, so a link from a resident, lead or home page opens THAT email instead of
  // dropping back to the plain inbox. The pooled thread still goes through filterThreadsByAccess below, so nothing outside the
  // person's access appears.
  const [pinnedThread, setPinnedThread] = useState(null);
  const { data: deepLinkFetched, isFetched: deepLinkFetchDone } = useQuery({
    queryKey: ["comm-thread-deeplink", deepLinkThreadId],
    queryFn: () => base44.entities.CommunicationThread.filter({ id: deepLinkThreadId }).then(r => r?.[0] || null).catch(() => null),
    enabled: !!deepLinkThreadId && !!user,
  });
  useEffect(() => {
    if (deepLinkFetched) setPinnedThread(deepLinkFetched);
  }, [deepLinkFetched]);
  // Internal Chat lives on its own page ("Chat" in the left menu). An old link to a chat thread on /communications moves there.
  useEffect(() => {
    if (chatOnly || !deepLinkFetched) return;
    if (deepLinkFetched.source_channel === "internal" || deepLinkFetched.department_key === "internal" || deepLinkFetched.inbox_type === "internal") {
      navigate(`/team-chat?thread=${encodeURIComponent(deepLinkFetched.id)}`, { replace: true });
    }
  }, [chatOnly, deepLinkFetched, navigate]);

  // Supervisors fetch all threads. Scoped users fetch only their personal + department threads.
  const { data: personalThreads = [], isLoading: loadingPersonal } = useQuery({
    queryKey: ["comm-threads-personal", user?.id, user?.email],
    queryFn: () => base44.entities.CommunicationThread.filter(
      { inbox_type: "personal", assigned_to: user?.id || user?.email },
      "-last_message_at", 300
    ),
    enabled: !!user && !isSupervisor && !chatOnly,
    refetchInterval: 20000,
  });

  // Multi-dept users get one query per department, merged. Base44 SDK has no
  // IN operator, so we issue a parallel query per department.
  const teamDeptKey = userDepartments.join(",");
  const { data: teamThreads = [], isLoading: loadingTeam } = useQuery({
    queryKey: ["comm-threads-team-multi", teamDeptKey],
    queryFn: async () => {
      if (userDepartments.length === 0) return [];
      const lists = await Promise.all(
        userDepartments.map(dept =>
          base44.entities.CommunicationThread.filter(
            { inbox_type: "team", department_key: dept },
            "-last_message_at", 300
          ).catch(() => [])
        )
      );
      const merged = [].concat(...lists);
      // Dedup by id in case a thread somehow appears in multiple results.
      return merged.filter((t, i, arr) => arr.findIndex(x => x.id === t.id) === i);
    },
    enabled: !!user && !isSupervisor && userDepartments.length > 0,
    refetchInterval: 20000,
  });

  const { data: internalThreadsRaw = [], isLoading: loadingInternal } = useQuery({
    queryKey: ["comm-threads-internal"],
    queryFn: () => base44.entities.CommunicationThread.filter(
      { source_channel: "internal" },
      "-last_message_at", 200
    ),
    enabled: !!user && !isSupervisor,
    refetchInterval: 20000,
  });

  // Internal threads can only be seen by participants. The list endpoint has no
  // server-side participant filter, so apply it client-side as a safety net.
  const internalThreads = useMemo(
    () => internalThreadsRaw.filter(t => isInternalParticipant(t, user)),
    [internalThreadsRaw, user]
  );

  // Workforce/LLC inbox class for the workforce-inbox roles (home_director,
  // compliance_manager). These roles are unscoped, so this fetches ALL workforce
  // team threads (every LLC). Skipped when the user is a supervisor (covered by
  // the all-threads query) or already has "workforce" in their departments
  // (covered by teamThreads) — dedup below handles any overlap regardless.
  // filterThreadsByAccess re-applies the same rule as the safety net.
  const fetchWorkforceThreads =
    !chatOnly &&
    !!user &&
    !isSupervisor &&
    getWorkforceInboxScope(functionalRole) !== null &&
    !userDepartments.includes(WORKFORCE_DEPARTMENT_KEY);
  const { data: workforceThreads = [], isLoading: loadingWorkforce } = useQuery({
    queryKey: ["comm-threads-workforce"],
    queryFn: () => base44.entities.CommunicationThread.filter(
      { inbox_type: "team", department_key: WORKFORCE_DEPARTMENT_KEY },
      "-last_message_at", 300
    ),
    enabled: fetchWorkforceThreads,
    refetchInterval: 20000,
  });

  const { data: supervisorThreads = [], isLoading: loadingSupervisor } = useQuery({
    queryKey: ["comm-threads-main", "all"],
    queryFn: () => base44.entities.CommunicationThread.filter({}, "-last_message_at", 500),
    enabled: !!user && isSupervisor,
    refetchInterval: 20000,
  });

  // Supervisors viewing an individual inbox need the full user record so the
  // compose modal can default the From address to that user's inbox_email.
  const { data: allUsers = [] } = useQuery({
    queryKey: ["all-users-inbox"],
    queryFn: async () => {
      const res = await base44.functions.invoke("listAllUsers", {});
      return res?.data?.users || [];
    },
    enabled: !!user && isSupervisor,
    staleTime: 60000,
  });

  // A team inbox that is open is read in full. The queries above stop at the newest 500 (supervisors, ALL inboxes together) or
  // 300 (one department), so a quiet inbox such as Placement showed 23 threads to a supervisor while the agent saw the newest 300
  // (recording 394, 2026-12-28: 665 placement threads exist). Only a department the viewer may open is fetched; the safety-net
  // filter below still decides what is shown.
  const openDeptKey = selectedView?.type === "dept" && selectedView.key && selectedView.key !== WORKFORCE_DEPARTMENT_KEY
    && (isSupervisor || userDepartments.includes(selectedView.key))
    ? selectedView.key : null;
  const { data: openDeptThreads = [] } = useQuery({
    queryKey: ["comm-threads-dept-full", openDeptKey],
    queryFn: () => filterAll("CommunicationThread", { inbox_type: "team", department_key: openDeptKey }, "-last_message_at"),
    enabled: !!user && !!openDeptKey,
    staleTime: 15000,
    refetchInterval: 30000,
  });

  // Merge and deduplicate; apply safety-net filter
  const allThreadsBase = (isSupervisor
    ? supervisorThreads
    : [...personalThreads, ...teamThreads, ...workforceThreads, ...internalThreads]
  ).concat(openDeptThreads).filter(
    (t, i, arr) => arr.findIndex(x => x.id === t.id) === i
  );
  const allThreadsRaw = pinnedThread && !allThreadsBase.some(t => t.id === pinnedThread.id)
    ? [...allThreadsBase, pinnedThread]
    : allThreadsBase;

  // Always run results through filterThreadsByAccess so a misconfigured query
  // can never leak threads from another department to a non-supervisor user.
  const allThreads = filterThreadsByAccess(allThreadsRaw, user, functionalRole)
    // chatOnly: whatever the lists or a deep link brought in, only chats the person takes part in are ever shown.
    .filter(t => !chatOnly || ((t.source_channel === "internal" || t.department_key === "internal") && isInternalParticipant(t, user)));
  const isLoading = isSupervisor ? loadingSupervisor : (loadingPersonal || loadingTeam || loadingWorkforce || loadingInternal);

  // ── Sent tab: every sent thread in this user's scopes, however old ──
  // The queries above stop at the newest 500 / 300 threads. While Sent is open
  // we also fetch, per scope above (same filters, no cap), the threads holding
  // an outbound message (src/lib/sentThreads.js). They are merged into the
  // pool the view filter reads from AFTER the same internal-participant and
  // filterThreadsByAccess checks, so nothing outside today's access appears.
  // allThreads itself (sidebar counts, deep links) is left unchanged.
  const sentTabOpen = !chatOnly && inboxFilterTab === "Sent";
  const sentScopes = useMemo(
    () => buildSentScopes({ isSupervisor, user, userDepartments, includeWorkforce: fetchWorkforceThreads }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isSupervisor, user?.id, user?.email, teamDeptKey, fetchWorkforceThreads]
  );
  const loadedThreadIdsRef = useRef([]);
  loadedThreadIdsRef.current = allThreads.map(t => t.id);
  const { data: sentResult, isLoading: loadingSent } = useQuery({
    queryKey: ["comm-threads-sent", sentScopes],
    queryFn: () => fetchSentThreads(sentScopes, () => loadedThreadIdsRef.current),
    enabled: !!user && sentTabOpen && sentScopes.length > 0,
    refetchInterval: 20000,
  });
  const sentThreadPool = useMemo(() => {
    if (!sentResult) return [];
    const { byScope } = sentResult;
    const internalOk = (byScope.internal || []).filter(t => isInternalParticipant(t, user));
    const raw = mergeThreadsById(byScope.all, byScope.personal, byScope.team, byScope.workforce, internalOk);
    return filterThreadsByAccess(raw, user, functionalRole);
  }, [sentResult, user, functionalRole]);
  // ── Whole-mailbox search ──
  // The lists above hold only the newest threads. Typing in the search box asks the database
  // (communication_search_threads) for every thread, of the inbox being viewed, that holds all the
  // typed words in a message. The database applies the same access rule as the thread list, and the
  // rows still go through filterThreadsByAccess below, so nothing outside the person's inboxes shows.
  const [inboxSearchQuery, setInboxSearchQuery] = useState("");
  const [searchLimit, setSearchLimit] = useState(200);
  const searchScope = (() => {
    const v = (isSupervisor || isMultiDept) ? selectedView : { type: inboxMode === "team" ? "dept" : inboxMode, key: user?.department };
    if (v?.type === "dept" && v.key && v.key !== WORKFORCE_DEPARTMENT_KEY) return { inboxType: "team", departmentKey: v.key };
    if (v?.type === "llc" && v.key) return { departmentKey: WORKFORCE_DEPARTMENT_KEY, departmentInboxId: v.key };
    return {};
  })();
  const searchScopeKey = JSON.stringify(searchScope);
  useEffect(() => { setSearchLimit(200); }, [inboxSearchQuery, searchScopeKey]);
  const { data: searchRows = [], isFetching: searchFetching } = useQuery({
    queryKey: ["comm-search-server", inboxSearchQuery, searchScopeKey, searchLimit],
    queryFn: () => searchThreadsOnServer(inboxSearchQuery, { ...searchScope, limit: searchLimit }).catch(() => []),
    enabled: !!user && !chatOnly && inboxSearchQuery.length >= 2,
    staleTime: 15000,
    keepPreviousData: true,
  });
  const searchPool = useMemo(
    () => (inboxSearchQuery.length >= 2 && searchRows.length ? filterThreadsByAccess(searchRows, user, functionalRole) : []),
    [inboxSearchQuery, searchRows, user, functionalRole]
  );
  const serverSearchHitIds = useMemo(() => new Set(searchPool.map(t => t.id)), [searchPool]);
  const threadSource = useMemo(() => {
    let base = sentTabOpen && sentThreadPool.length ? mergeThreadsById(allThreads, sentThreadPool) : allThreads;
    if (searchPool.length) base = mergeThreadsById(base, searchPool);
    return base;
  }, [sentTabOpen, sentThreadPool, allThreads, searchPool]);

  // Derive threads for the center panel based on selected view / inbox mode.
  // Trash/Junk are cross-folder views; every normal folder hides both
  // soft-deleted and junk threads. All stay access-gated (allThreads already is).
  const isTrashView =
    (isSupervisor || isMultiDept) ? selectedView.type === "trash" : inboxMode === "trash";
  const isJunkView =
    (isSupervisor || isMultiDept) ? selectedView.type === "junk" : inboxMode === "junk";
  // Active custom-folder view + the folder id being viewed.
  const isFolderView =
    (isSupervisor || isMultiDept) ? selectedView.type === "folder" : inboxMode === "folder";
  const activeFolderId = isFolderView
    ? ((isSupervisor || isMultiDept) ? selectedView.key : selectedFolderId)
    : null;

  // Active LLC "timesheet" inbox view. Regular variant keys off inboxMode +
  // selectedLlcId; supervisor / multi-dept keys off selectedView.
  const isLlcView =
    (isSupervisor || isMultiDept) ? selectedView.type === "llc" : inboxMode === "llc";
  const activeLlcId = isLlcView
    ? ((isSupervisor || isMultiDept) ? selectedView.key : selectedLlcId)
    : null;
  const activeLlcSender = findLlcSender(llcSenders, activeLlcId);
  // The ONLY permitted LLC label is llc_sender.display_name — never the llc_id.
  const activeLlcLabel = llcInboxLabel(activeLlcSender)
    || ((isSupervisor || isMultiDept) && selectedView.type === "llc" ? selectedView.label : null)
    || "Timesheets";

  // Selection handler shared by all sidebar variants.
  const onSelectLlc = (llcId, displayName) => {
    if (isSupervisor || isMultiDept) {
      setSelectedView({ type: "llc", key: llcId, label: displayName });
    } else {
      setSelectedLlcId(llcId);
      setInboxMode("llc");
    }
  };

  // Folders are PER-USER: each user sees only the folders they created. Scoped
  // to the current (actual) user and returned as { id, name } objects so the UI
  // keys on folder id, not name.
  const { data: folderRows } = useQuery({
    queryKey: ["communication-folders", actualUser?.id],
    queryFn: () => base44.entities.CommunicationFolder.filter({ created_by: actualUser?.id }, "name", 200),
    enabled: !!actualUser?.id,
    refetchInterval: 30000,
  });
  // Shared inbox folders (and subfolders) are visible to everyone who can open
  // that inbox; the database decides who sees which.
  const { data: sharedRows } = useSharedFolders();
  const { data: sharedFilings } = useQuery({
    queryKey: SHARED_FILINGS_KEY,
    queryFn: fetchSharedFilings,
    refetchInterval: 20000,
  });
  const folders = useMemo(
    () => [
      ...(folderRows || []).map(f => ({ id: f.id, name: f.name })),
      // A company (LLC) inbox's shared folders are offered only while that inbox (or one of its folders) is open.
      ...(sharedRows || [])
        .filter(f => !f.department_key?.startsWith(`${WORKFORCE_DEPARTMENT_KEY}:`)
          || f.department_key === `${WORKFORCE_DEPARTMENT_KEY}:${activeLlcId}`
          || f.department_key === (sharedRows || []).find(r => r.id === activeFolderId)?.department_key)
        .map(f => ({ id: f.id, name: folderPath(sharedRows, f.id), shared: true, department_key: f.department_key })),
    ],
    [folderRows, sharedRows, activeLlcId, activeFolderId]
  );

  // Per-user thread→folder assignments (communication_thread_folder rows for
  // this user). One folder per thread per user. Filing is per-user, so this map
  // — not a shared thread.folder column — decides what shows in each folder.
  const { data: assignRows } = useQuery({
    queryKey: ["communication-thread-folders", actualUser?.id],
    queryFn: () => filterAll("CommunicationThreadFolder", { user_id: actualUser?.id }, "-created_date"),
    enabled: !!actualUser?.id,
    refetchInterval: 20000,
  });
  const folderMap = useMemo(() => {
    const m = {};
    for (const r of (sharedFilings || [])) if (r.thread_id) m[r.thread_id] = r.folder_id;
    // A personal filing overrides a shared one for that person.
    for (const r of (assignRows || [])) if (r.thread_id) m[r.thread_id] = r.folder_id;
    return m;
  }, [assignRows, sharedFilings]);

  // Label for the active folder view (looked up by id).
  const activeFolderLabel = useMemo(
    () => (sharedRows || []).some(f => f.id === activeFolderId)
      ? folderPath(sharedRows, activeFolderId)
      : folders.find(f => f.id === activeFolderId)?.name || "Folder",
    [folders, activeFolderId, sharedRows]
  );

  const threads = useMemo(() => {
    const base = (() => {
    if (isSupervisor || isMultiDept) {
      const { type, key, userId, userEmail } = selectedView;
      if (type === "my") {
        return threadSource.filter(
          t => t.inbox_type === "personal" &&
            (t.assigned_to === user?.id || t.assigned_to === user?.email)
        );
      }
      if (type === "dept") {
        // Multi-dept users can only access their own departments — defense in
        // depth on top of filterThreadsByAccess.
        if (isMultiDept && !userDepartments.includes(key)) return [];
        return threadSource.filter(t => t.department_key === key && t.inbox_type === "team");
      }
      if (type === "user") {
        // Individual-inbox view is supervisor-only.
        if (!isSupervisor) return [];
        return threadSource.filter(
          t => t.assigned_to === userId || t.assigned_to === userEmail
        );
      }
      if (type === "internal") {
        return threadSource.filter(
          t => t.source_channel === "internal" || t.department_key === "internal"
        );
      }
      if (type === "llc") {
        // Threads are written with department_key='workforce' and
        // department_inbox_id=<llc_id> by the resend-inbound edge function.
        return threadSource.filter(
          t => t.department_key === WORKFORCE_DEPARTMENT_KEY && t.department_inbox_id === key
        );
      }
      // Trash (and any other type) falls through to the full access-gated set;
      // the is_deleted gate below narrows it to trashed-only.
      return threadSource;
    } else {
      // Regular user filtering
      if (inboxMode === "my") {
        return threadSource.filter(
          t => t.inbox_type === "personal" &&
            (t.assigned_to === user?.id || t.assigned_to === user?.email)
        );
      }
      if (inboxMode === "team") {
        if (!user?.department) return []; // no department = no team threads
        return threadSource.filter(t => t.inbox_type === "team" && t.department_key === user.department);
      }
      if (inboxMode === "internal") {
        return threadSource.filter(
          t => t.source_channel === "internal" || t.department_key === "internal"
        );
      }
      if (inboxMode === "llc") {
        return threadSource.filter(
          t => t.department_key === WORKFORCE_DEPARTMENT_KEY && t.department_inbox_id === selectedLlcId
        );
      }
      return threadSource;
    }
    })();
    // View precedence: Trash (deleted) → Junk (junk, not deleted) → custom
    // folder (filed into activeFolderId for THIS user via folderMap) → normal
    // folders (none of the above, and NOT filed into any of MY custom folders).
    if (isTrashView) return base.filter(t => t.is_deleted);
    if (isJunkView) return base.filter(t => t.is_junk && !t.is_deleted);
    if (isFolderView) return base.filter(t => folderMap[t.id] === activeFolderId && !t.is_deleted && !t.is_junk);
    return base.filter(t => !folderMap[t.id] && !t.is_deleted && !t.is_junk);
  }, [threadSource, isSupervisor, isMultiDept, selectedView, inboxMode, selectedLlcId, user, userDepartments, isTrashView, isJunkView, isFolderView, activeFolderId, folderMap]);

  // Deep-link: consume `?thread={id}` once `allThreads` is loaded. We switch
  // the active inbox to whatever inbox the thread lives in (so the thread
  // list shows it as selected) and clear the query param so refresh doesn't
  // re-trigger. Falls back silently if the user can't access the thread.
  useEffect(() => {
    if (!deepLinkThreadId || allThreads.length === 0) return;
    const target = allThreads.find(t => t.id === deepLinkThreadId);
    // Not in the loaded lists: wait for the by-id fetch (it is merged into allThreads above) before giving up.
    if (!target && !deepLinkFetchDone) return;
    if (!target) {
      // Thread not in the user's accessible set — drop the param.
      const next = new URLSearchParams(searchParams);
      next.delete("thread");
      setSearchParams(next, { replace: true });
      return;
    }

    const isTrashT = !!target.is_deleted;
    const isJunkT = !target.is_deleted && !!target.is_junk;
    const isInternalT = target.source_channel === "internal" || target.department_key === "internal" || target.inbox_type === "internal";
    if (isSupervisor || isMultiDept) {
      if (isTrashT) {
        setSelectedView({ type: "trash" });
      } else if (isJunkT) {
        setSelectedView({ type: "junk" });
      } else if (isInternalT) {
        setSelectedView({ type: "internal" });
      } else if (target.department_key === WORKFORCE_DEPARTMENT_KEY && target.department_inbox_id) {
        setSelectedView({ type: "llc", key: target.department_inbox_id, label: llcInboxLabel(findLlcSender(llcSenders, target.department_inbox_id)) || "Timesheets" });
      } else if (target.inbox_type === "team" && target.department_key) {
        setSelectedView({ type: "dept", key: target.department_key, label: target.department_key.replace(/_/g, " ") });
      } else if (target.assigned_to === user?.id || target.assigned_to === user?.email) {
        setSelectedView({ type: "my" });
      } else if (target.assigned_to && isSupervisor) {
        // Individual-inbox view exists only for supervisors. Multi-dept
        // users fall through to "my" if it's not theirs.
        setSelectedView({ type: "user", userId: target.assigned_to, userEmail: target.assigned_to, label: target.assigned_to });
      } else {
        setSelectedView({ type: "my" });
      }
    } else {
      if (isTrashT) setInboxMode("trash");
      else if (isJunkT) setInboxMode("junk");
      else if (isInternalT) setInboxMode("internal");
      else if (target.department_key === WORKFORCE_DEPARTMENT_KEY && target.department_inbox_id) {
        setSelectedLlcId(target.department_inbox_id);
        setInboxMode("llc");
      }
      else if (target.inbox_type === "team") setInboxMode("team");
      else setInboxMode("my");
    }
    skipNextResetRef.current = true;
    setSelectedThreadId(target.id);

    const next = new URLSearchParams(searchParams);
    next.delete("thread");
    setSearchParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deepLinkThreadId, allThreads.length, deepLinkFetchDone]);

  // Auto-select first thread (skipped while a deep-link is being consumed)
  useEffect(() => {
    if (deepLinkThreadId) return;
    if (!selectedThreadId && threads.length > 0) {
      setSelectedThreadId(threads[0].id);
    }
  }, [threads, selectedThreadId, deepLinkThreadId]);

  // Reset thread selection when view changes — but skip the cycle right after
  // a deep-link consumption, since the deep-link handler itself sets the view
  // and the thread together.
  useEffect(() => {
    if (skipNextResetRef.current) {
      skipNextResetRef.current = false;
      return;
    }
    setSelectedThreadId(null);
  }, [selectedView, inboxMode, selectedLlcId]);

  const selectedThread = threadSource.find(t => t.id === selectedThreadId) || null;

  // Mark the open thread read for the current real user (per-user read-state).
  useEffect(() => {
    if (selectedThreadId && selectedThread && isThreadUnread(selectedThread)) {
      markThreadRead(selectedThreadId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedThreadId, selectedThread?.last_message_at]);

  // Internal chat: opening a chat marks it read for this login (database checks they are a participant).
  useEffect(() => {
    if (!selectedThreadId || !selectedThread) return;
    if (selectedThread.source_channel !== "internal" && selectedThread.department_key !== "internal") return;
    supabase.rpc("chat_mark_read", { p_thread: String(selectedThreadId) })
      .then(() => qc.invalidateQueries({ queryKey: [CHAT_UNREAD_QUERY_KEY] }))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedThreadId, selectedThread?.last_message_at]);

  // Tell the app-wide new-email alert which thread is open, so a message
  // arriving on the thread the user is already reading raises no toast or
  // chime. Cleared when this page unmounts.
  useEffect(() => {
    setActiveThread(selectedThreadId || null);
    return () => setActiveThread(null);
  }, [selectedThreadId, setActiveThread]);

  // Determine label to show on each thread row for supervisor
  function getThreadInboxLabel(thread) {
    if (!isSupervisor) return null;
    if (thread.department_key && thread.inbox_type === "team") {
      return thread.department_key.replace(/_/g, " ");
    }
    return null;
  }

  function handleComposeCreated(thread) {
    setComposeOpen(false);
    if (!thread) return;
    qc.invalidateQueries({ queryKey: ["comm-threads-main", "all"] });
    qc.invalidateQueries({ queryKey: ["comm-threads-personal"] });
    qc.invalidateQueries({ queryKey: ["comm-threads-team"] });
    setSelectedThreadId(thread.id);
  }

  function handleNewDMCreated(thread) {
    qc.invalidateQueries({ queryKey: ["comm-threads-internal"] });
    qc.invalidateQueries({ queryKey: ["comm-threads-main", "all"] });
    // Keep the new chat in the pool right away (the lists refill a moment later) and, on a phone or narrow window, open it:
    // otherwise the list stays on screen and there is no box to type in.
    if (thread?.id) setPinnedThread(thread);
    setSelectedThreadId(thread.id);
    setMobileView("thread");
    if (!isSupervisor) setInboxMode("internal");
    else setSelectedView({ type: "internal" });
  }

  function handleSelectThread(id) {
    setSelectedThreadId(id);
    setMobileView("thread");
  }

  const isInternal =
    (isSupervisor && selectedView.type === "internal") ||
    (!isSupervisor && inboxMode === "internal") ||
    selectedThread?.source_channel === "internal" ||
    selectedThread?.department_key === "internal";

  // ──────────────────────────────────────────────────────────────────────
  // Layout assembly. We render ONE three-column shell for all variants
  // (regular / multi-dept / supervisor) — the FolderRail handles per-
  // variant nav, and the message-list / thread-panel / contact-panel reuse
  // the existing GHL* components unchanged.
  // ──────────────────────────────────────────────────────────────────────

  const variant = isSupervisor ? "supervisor" : isMultiDept ? "multiDept" : "regular";

  // Pick the active type for the message-list "label" header
  const activeViewType = (isSupervisor || isMultiDept) ? selectedView.type : inboxMode;
  const activeViewLabel = activeViewType === "folder"
    ? activeFolderLabel
    : activeViewType === "llc"
    ? activeLlcLabel
    : (isSupervisor || isMultiDept)
      ? (selectedView.label || (selectedView.type === "my" ? "My Inbox" : selectedView.type === "internal" ? "Internal Chat" : selectedView.type === "trash" ? "Trash" : selectedView.type === "junk" ? "Junk" : "Inbox"))
      : (inboxMode === "my" ? "My Inbox" : inboxMode === "team" ? "Team Inbox" : inboxMode === "internal" ? "Internal Chat" : inboxMode === "trash" ? "Trash" : inboxMode === "junk" ? "Junk" : "Inbox");

  // Select a custom folder by id (variant-aware). Receives the { id, name }.
  const onSelectFolder = (folder) => {
    if (isSupervisor || isMultiDept) {
      setSelectedView({ type: "folder", key: folder.id, label: folder.name });
    } else {
      setSelectedFolderId(folder.id);
      setInboxMode("folder");
    }
  };

  // Create a per-user folder; createFolder returns the new folder id (resp.data)
  // so callers (e.g. the Move-to "New folder…" flow) can file into it.
  const handleCreateFolder = async (name) => {
    const n = (name || "").trim();
    if (!n) return undefined;
    const r = await base44.functions.invoke("createFolder", { name: n });
    qc.invalidateQueries({ queryKey: ["communication-folders", actualUser?.id] });
    return r?.data;
  };

  // Delete one of MY folders; its threads return to my inbox (the assignment
  // rows are cleared server-side). If I was viewing it, fall back to My Inbox.
  const handleDeleteFolder = async (folderId) => {
    await base44.functions.invoke("deleteFolder", { folder_id: folderId });
    qc.invalidateQueries({ queryKey: ["communication-folders", actualUser?.id] });
    qc.invalidateQueries({ queryKey: SHARED_FILINGS_KEY });
    qc.invalidateQueries({ queryKey: ["communication-thread-folders", actualUser?.id] });
    qc.invalidateQueries({
      predicate: q =>
        typeof q.queryKey?.[0] === "string" && q.queryKey[0].startsWith("comm-threads"),
    });
    if (activeFolderId === folderId) {
      setInboxMode("my");
      setSelectedView({ type: "my" });
      setSelectedFolderId(null);
    }
  };

  // Drag-and-drop filing target handler (drag wiring lands in a follow-up PR;
  // kept ready here). Folder filing is per-user via bulkSetThreadFolder.
  const handleDropThreads = async (target, ids) => {
    if (!ids?.length) return;
    if (target.type === "folder") await base44.functions.invoke("bulkSetThreadFolder", { ids, folder_id: target.id });
    else if (target.type === "trash") await base44.functions.invoke("bulkSetThreadDeleted", { ids, deleted: true });
    else if (target.type === "junk") await base44.functions.invoke("bulkSetThreadJunk", { ids, junk: true });
    else return;
    qc.invalidateQueries({ queryKey: ["communication-thread-folders", actualUser?.id] });
    qc.invalidateQueries({ queryKey: SHARED_FILINGS_KEY });
    qc.invalidateQueries({
      predicate: q =>
        typeof q.queryKey?.[0] === "string" && q.queryKey[0].startsWith("comm-threads"),
    });
  };

  const isContactsView = activeViewType === "contacts";

  const supervisorComposeProps = (isSupervisor || isMultiDept) ? (() => {
    const supActiveInboxType =
      selectedView.type === "dept" ? "team"
      : selectedView.type === "user" ? "individual"
      : selectedView.type === "my" ? "personal"
      : selectedView.type === "contacts" ? "contacts"
      : "personal";
    const supActiveUser = selectedView.type === "user"
      ? allUsers.find(u => u.id === selectedView.userId || u.email === selectedView.userEmail) || null
      : null;
    return { activeInboxType: supActiveInboxType, activeUser: supActiveUser };
  })() : null;

  // ── Narrow (mobile-ish) single-column degrade ──
  // Below 900px the three-column layout collapses to a stack: folder-rail
  // is a slide-over, list and thread alternate by mobileView state.
  if (isNarrow) {
    return (
      <>
      <NarrowLayout
        chatOnly={chatOnly}
        onReply={() => openComposeWindow("reply")}
        onReplyAll={() => openComposeWindow("replyAll")}
        onForward={() => openComposeWindow("forward")}
        onComposeNew={() => openComposeWindow("new")}
        variant={variant}
        allThreads={allThreads}
        selectedView={selectedView}
        onSelectView={setSelectedView}
        currentUser={user}
        departments={userDepartments}
        user={user}
        inboxMode={inboxMode}
        setInboxMode={setInboxMode}
        userDepartments={userDepartments}
        threads={threads}
        isLoading={isLoading}
        selectedThreadId={selectedThreadId}
        onSelectThread={handleSelectThread}
        isSupervisor={isSupervisor}
        getThreadInboxLabel={getThreadInboxLabel}
        activeViewLabel={activeViewLabel}
        isContactsView={isContactsView}
        mobileView={mobileView}
        setMobileView={setMobileView}
        selectedThread={selectedThread}
        isInternal={isInternal}
        contactPanelOpen={contactPanelOpen}
        setContactPanelOpen={setContactPanelOpen}
        inboxFilterTab={inboxFilterTab}
        setInboxFilterTab={setInboxFilterTab}
        sentThreadIds={sentResult?.ids}
        sentLoading={sentTabOpen && loadingSent}
        onCompose={() => setComposeOpen(true)}
        onNewDirectMessage={() => setNewDMOpen(true)}
        onThreadUpdated={() => qc.invalidateQueries({ queryKey: ["comm-threads-main"] })}
        newDMOpen={newDMOpen}
        composeOpen={composeOpen}
        onCloseDM={() => setNewDMOpen(false)}
        onDMCreated={handleNewDMCreated}
        onComposeClose={(thread) => { handleComposeCreated(thread); setComposeInitialDraft(null); }}
        supervisorComposeProps={supervisorComposeProps}
        selectedViewKey={selectedView.type === "dept" ? selectedView.key : null}
        extraDepartmentKeys={userDepartments}
        actualUserId={actualUser?.id}
        userDrafts={userDrafts}
        composeInitialDraft={composeInitialDraft}
        onOpenDraft={handleOpenDraft}
        commsThemeClass={commsThemeClass}
        commsTheme={commsTheme}
        onToggleCommsTheme={toggleCommsTheme}
        onOpenSignature={() => setSignatureOpen(true)}
        signatureHtml={signatureHtml}
        isTrashView={isTrashView}
        isJunkView={isJunkView}
        canPurge={isSupervisor}
        folders={folders}
        activeFolderId={activeFolderId}
        activeViewType={activeViewType}
        onSelectFolder={onSelectFolder}
        onCreateFolder={handleCreateFolder}
        onDeleteFolder={handleDeleteFolder}
        onDropThreads={handleDropThreads}
        llcSenders={llcSenders}
        activeLlcId={activeLlcId}
        onSelectLlc={onSelectLlc}
        isLlcView={isLlcView}
        activeLlcSender={activeLlcSender}
      />
      {renderComposePopout(selectedThread)}
      <SignatureEditorModal
        open={signatureOpen}
        onClose={() => setSignatureOpen(false)}
        themeClass={commsThemeClass}
        initialHtml={signatureHtml}
        onSaved={(html) => setSignatureHtml(html)}
      />
      </>
    );
  }

  return (
    <>
      {newDMOpen && <NewDirectMessageModal open={newDMOpen} themeClass={commsThemeClass} onClose={() => setNewDMOpen(false)} onThreadCreated={handleNewDMCreated} />}
      {composeOpen && (
        <ComposeEmailModal
          open={composeOpen}
          themeClass={commsThemeClass}
          onClose={(thread) => { handleComposeCreated(thread); setComposeInitialDraft(null); }}
          activeInboxType={
            isLlcView ? "llc"
            : (supervisorComposeProps?.activeInboxType
              ?? (inboxMode === "team" ? "team" : inboxMode === "contacts" ? "contacts" : "personal"))
          }
          activeDepartmentKey={
            (isSupervisor || isMultiDept)
              ? (selectedView.type === "dept" ? selectedView.key : null)
              : (inboxMode === "team" ? (userDepartments[0] || user?.department || null) : null)
          }
          activeUser={supervisorComposeProps?.activeUser || null}
          activeLlcId={activeLlcId}
          activeLlcSender={activeLlcSender}
          extraDepartmentKeys={userDepartments}
          initialDraft={composeInitialDraft}
          signatureHtml={signatureHtml}
        />
      )}

      <div className={commsThemeClass} style={{
        display: "flex",
        height: "calc(100vh - 4rem)",
        margin: "-1.5rem",
        overflow: "hidden",
        background: "hsl(var(--background))",
      }}>
        {/* ── Column 1: Folder rail (not in chat-only mode) ── */}
        {!chatOnly && <div style={{
          display: readingExpanded ? "none" : "flex",
          width: collapsed.folderRail ? "44px" : `${widths.folderRail}px`,
          minWidth: collapsed.folderRail ? "44px" : `${widths.folderRail}px`,
          flexShrink: 0,
          borderRight: "1px solid hsl(var(--border))",
          flexDirection: "column",
          background: "hsl(var(--card))",
          transition: "width 0.15s ease, min-width 0.15s ease",
        }}>
          <FolderRail
            variant={variant}
            allThreads={allThreads}
            selectedView={selectedView}
            onSelectView={setSelectedView}
            currentUser={user}
            departments={userDepartments}
            user={user}
            inboxMode={inboxMode}
            setInboxMode={setInboxMode}
            userDepartments={userDepartments}
            filterTab={inboxFilterTab}
            onJumpToFilter={setInboxFilterTab}
            collapsed={collapsed.folderRail}
            onToggleCollapse={() => toggleCollapsed("folderRail")}
            draftsCount={userDrafts.length}
            folders={folders}
            activeFolderId={activeFolderId}
            activeViewType={activeViewType}
            onSelectFolder={onSelectFolder}
            onCreateFolder={handleCreateFolder}
            onDeleteFolder={handleDeleteFolder}
            onDropThreads={handleDropThreads}
            llcSenders={llcSenders}
            activeLlcId={activeLlcId}
            onSelectLlc={onSelectLlc}
          />
        </div>}

        {!chatOnly && !collapsed.folderRail && !readingExpanded && (
          <ResizeHandle
            ariaLabel="Resize folder rail"
            onMouseDown={(e) => startDrag("folderRail", e, { min: 180, max: 360 })}
          />
        )}

        {isContactsView ? (
          <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>
            <ContactsTab />
          </div>
        ) : (
          <>
            {/* ── Column 2: Message list ── */}
            <div style={{
              width: `${widths.messageList}px`,
              minWidth: `${widths.messageList}px`,
              flexShrink: 0,
              borderRight: "1px solid hsl(var(--border))",
              display: readingExpanded ? "none" : "flex", flexDirection: "column",
              background: "hsl(var(--card))",
            }}>
              <GHLInboxPanel
              chatOnly={chatOnly}
                onOpenThreadExpanded={(id) => { handleSelectThread(id); setReadingExpanded(true); }}
                inboxMode={activeViewType}
                setInboxMode={(isSupervisor || isMultiDept) ? undefined : setInboxMode}
                inboxLabel={activeViewLabel}
                threads={threads}
                isLoading={isLoading}
                selectedThreadId={selectedThreadId}
                onSelectThread={handleSelectThread}
                isSupervisor={isSupervisor}
                getThreadInboxLabel={getThreadInboxLabel}
                onNewDirectMessage={() => setNewDMOpen(true)}
                onCompose={() => setComposeOpen(true)}
                controlledFilterTab={inboxFilterTab}
                onSearchQueryChange={setInboxSearchQuery}
                serverSearchHitIds={serverSearchHitIds}
                serverSearchLoading={searchFetching}
                serverSearchHasMore={inboxSearchQuery.length >= 2 && searchRows.length >= searchLimit && searchLimit < 1000}
                onLoadMoreSearch={() => setSearchLimit(n => Math.min(n + 200, 1000))}
                onFilterTabChange={setInboxFilterTab}
                sentThreadIds={sentResult?.ids}
                sentLoading={sentTabOpen && loadingSent}
                draftsCount={userDrafts.length}
                actualUserId={actualUser?.id}
                onOpenDraft={handleOpenDraft}
                commsTheme={commsTheme}
                onToggleTheme={toggleCommsTheme}
                onOpenSignature={() => setSignatureOpen(true)}
                isTrashView={isTrashView}
                isJunkView={isJunkView}
                canPurge={isSupervisor}
                folders={folders}
              />
            </div>

            {!readingExpanded && (
              <ResizeHandle
                ariaLabel="Resize message list"
                onMouseDown={(e) => startDrag("messageList", e, { min: 280, max: 560 })}
              />
            )}

            {/* ── Column 3: Reading pane (+ optional contact strip) ── */}
            <div style={{
              flex: 1, minWidth: 0, minHeight: 0,
              display: "flex", flexDirection: "column", overflow: "hidden",
            }}>
              {readingExpanded && (
                <div style={{ padding: "0.375rem 0.75rem", borderBottom: "1px solid hsl(var(--border))", background: "hsl(var(--card))", flexShrink: 0 }}>
                  <button
                    type="button"
                    onClick={() => setReadingExpanded(false)}
                    title="Back to the list (Esc)"
                    className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-border text-xs font-semibold text-foreground hover:bg-muted/60 cursor-pointer"
                  >
                    ← Back to list
                  </button>
                </div>
              )}
              {selectedThread && !isInternal && (
                <ReadingPaneActionBar
                  onReply={() => openComposeWindow("reply")}
                  onReplyAll={() => openComposeWindow("replyAll")}
                  onForward={() => openComposeWindow("forward")}
                  contactPanelOpen={contactPanelOpen}
                  onToggleContactPanel={() => setContactPanelOpen(v => !v)}
                />
              )}
              <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>
                <GHLThreadPanel
                  allThreads={threads}
                  onOpenThread={handleSelectThread}
                  thread={selectedThread}
                  isInternal={isInternal}
                  isSupervisor={isSupervisor}
                  allUsers={[]}
                  onThreadUpdated={() => qc.invalidateQueries({ queryKey: ["comm-threads-main"] })}
                  onComposeNew={() => openComposeWindow("new")}
                />
              </div>
            </div>

            {!contactPanelOpen && (
              <button
                type="button"
                onClick={() => setContactPanelOpen(true)}
                title="Show the details panel"
                aria-label="Show the details panel"
                style={{
                  width: "22px", flexShrink: 0, cursor: "pointer",
                  borderLeft: "1px solid hsl(var(--border))",
                  background: "hsl(var(--card))", color: "hsl(var(--muted-foreground))",
                  writingMode: "vertical-rl", fontSize: "11px", fontWeight: 600,
                }}
              >
                ◂ Details
              </button>
            )}
            {contactPanelOpen && (
              <>
                <ResizeHandle
                  ariaLabel="Resize contact panel"
                  onMouseDown={(e) => startDrag("contactPanel", e, { min: 240, max: 480 })}
                  onToggle={() => setContactPanelOpen(false)}
                  toggleLabel="Hide the details panel on the right"
                  toggleDirection="right"
                />
                <div style={{
                  width: `${widths.contactPanel}px`,
                  minWidth: `${widths.contactPanel}px`,
                  flexShrink: 0,
                  borderLeft: "1px solid hsl(var(--border))",
                  display: "flex", flexDirection: "column",
                  background: "hsl(var(--card))",
                  overflowY: "auto",
                }}>
                  <GHLContactPanel
                    thread={selectedThread}
                    isInternal={isInternal}
                    isSupervisor={isSupervisor}
                    onThreadUpdated={() => qc.invalidateQueries({ queryKey: ["comm-threads-main"] })}
                  />
                </div>
              </>
            )}
          </>
        )}
      </div>

      {renderComposePopout(selectedThread)}
      <SignatureEditorModal
        open={signatureOpen}
        onClose={() => setSignatureOpen(false)}
        themeClass={commsThemeClass}
        initialHtml={signatureHtml}
        onSaved={(html) => setSignatureHtml(html)}
      />
    </>
  );
}

// ──────────────────────────────────────────────────────────────────────────
// Narrow viewport degrade. Single-column stack: message list by default,
// tap a thread → reading pane (with back), folder rail becomes a slide-over.
// This is intentionally a basic degrade per the brief — full mobile polish
// lands in a later phase. We render the SAME GHL* components so all access
// filtering and behavior is identical.
// ──────────────────────────────────────────────────────────────────────────
function NarrowLayout({
  variant, allThreads, selectedView, onSelectView, currentUser, departments,
  user, inboxMode, setInboxMode, userDepartments,
  threads, isLoading, selectedThreadId, onSelectThread, isSupervisor,
  getThreadInboxLabel, activeViewLabel, isContactsView,
  mobileView, setMobileView, selectedThread, isInternal,
  contactPanelOpen, setContactPanelOpen,
  inboxFilterTab, setInboxFilterTab, sentThreadIds, sentLoading,
  onCompose, onNewDirectMessage, onThreadUpdated,
  newDMOpen, composeOpen, onCloseDM, onDMCreated, onComposeClose,
  supervisorComposeProps, selectedViewKey, extraDepartmentKeys,
  onReply, onReplyAll, onForward, onComposeNew,
  actualUserId, userDrafts, composeInitialDraft, onOpenDraft,
  commsThemeClass, commsTheme, onToggleCommsTheme, onOpenSignature, signatureHtml,
  isTrashView, isJunkView, canPurge,
  folders, activeFolderId, activeViewType, onSelectFolder,
  onCreateFolder, onDeleteFolder, onDropThreads,
  llcSenders = [], activeLlcId, onSelectLlc, isLlcView, activeLlcSender,
  chatOnly = false,
}) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  // On a phone the shell sits between the top bar and the bottom tab bar
  // (main has 16px padding there, not 24px, and the tab bar overlays it).
  const isPhone = useIsMobile();

  return (
    <>
      {newDMOpen && <NewDirectMessageModal open={newDMOpen} themeClass={commsThemeClass} onClose={onCloseDM} onThreadCreated={onDMCreated} />}
      {composeOpen && (
        <ComposeEmailModal
          open={composeOpen}
          themeClass={commsThemeClass}
          onClose={onComposeClose}
          activeInboxType={
            isLlcView ? "llc"
            : (supervisorComposeProps?.activeInboxType
              ?? (inboxMode === "team" ? "team" : inboxMode === "contacts" ? "contacts" : "personal"))
          }
          activeDepartmentKey={selectedViewKey ?? (inboxMode === "team" ? (userDepartments[0] || user?.department || null) : null)}
          activeUser={supervisorComposeProps?.activeUser || null}
          activeLlcId={activeLlcId}
          activeLlcSender={activeLlcSender}
          extraDepartmentKeys={extraDepartmentKeys}
          initialDraft={composeInitialDraft || null}
          signatureHtml={signatureHtml}
        />
      )}

      <div className={commsThemeClass} style={{
        display: "flex", flexDirection: "column",
        ...(isPhone
          ? { height: "calc(100dvh - 57px - 65px - env(safe-area-inset-bottom))", margin: "-1rem -1rem -24px" }
          : { height: "calc(100vh - 4rem)", margin: "-1.5rem" }),
        overflow: "hidden", background: "hsl(var(--background))",
        position: "relative",
      }}>
        {/* Folder-rail slide-over */}
        {drawerOpen && !chatOnly && (
          <>
            <div
              onClick={() => setDrawerOpen(false)}
              style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,0.4)", zIndex: 20 }}
            />
            <div style={{
              position: "absolute", top: 0, bottom: 0, left: 0,
              width: "260px", zIndex: 21,
              background: "hsl(var(--card))",
              borderRight: "1px solid hsl(var(--border))",
              boxShadow: "4px 0 16px rgba(0,0,0,0.2)",
            }}>
              <FolderRail
                variant={variant}
                allThreads={allThreads}
                selectedView={selectedView}
                onSelectView={(v) => { onSelectView(v); setDrawerOpen(false); }}
                currentUser={currentUser}
                departments={departments}
                user={user}
                inboxMode={inboxMode}
                setInboxMode={(m) => { setInboxMode(m); setDrawerOpen(false); }}
                userDepartments={userDepartments}
                filterTab={inboxFilterTab}
                onJumpToFilter={(t) => { setInboxFilterTab(t); setDrawerOpen(false); }}
                collapsed={false}
                onToggleCollapse={() => setDrawerOpen(false)}
                folders={folders}
                activeFolderId={activeFolderId}
                activeViewType={activeViewType}
                onSelectFolder={(folder) => { onSelectFolder(folder); setDrawerOpen(false); }}
                onCreateFolder={onCreateFolder}
                onDeleteFolder={onDeleteFolder}
                onDropThreads={onDropThreads}
                llcSenders={llcSenders}
                activeLlcId={activeLlcId}
                onSelectLlc={(llcId, name) => { onSelectLlc(llcId, name); setDrawerOpen(false); }}
              />
            </div>
          </>
        )}

        {/* Top thin bar with drawer toggle */}
        <div style={{
          display: "flex", alignItems: "center", gap: "0.5rem",
          padding: "0.5rem 0.75rem",
          borderBottom: "1px solid hsl(var(--border))",
          background: "hsl(var(--card))",
          flexShrink: 0,
        }}>
          {mobileView === "thread" && selectedThread ? (
            <button
              onClick={() => setMobileView("list")}
              style={{
                display: "flex", alignItems: "center", gap: "0.25rem",
                padding: "0.25rem 0.5rem",
                fontSize: "0.8125rem", color: "hsl(var(--muted-foreground))",
                background: "transparent", border: "none", cursor: "pointer",
              }}
            >
              <ChevronLeft style={{ width: "0.9rem", height: "0.9rem" }} />
              Back
            </button>
          ) : chatOnly ? null : (
            <button
              onClick={() => setDrawerOpen(true)}
              style={{
                padding: "0.25rem 0.5rem",
                fontSize: "0.8125rem", color: "hsl(var(--muted-foreground))",
                background: "transparent", border: "1px solid hsl(var(--border))",
                borderRadius: "0.4rem", cursor: "pointer",
              }}
            >
              Folders
            </button>
          )}
          <span style={{ fontSize: "0.875rem", fontWeight: "600", color: "hsl(var(--foreground))", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {isContactsView ? "Contacts" : activeViewLabel}
          </span>
        </div>

        {isContactsView ? (
          <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>
            <ContactsTab />
          </div>
        ) : mobileView === "list" ? (
          <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", background: "hsl(var(--card))" }}>
            <GHLInboxPanel
              chatOnly={chatOnly}
              inboxMode={isSupervisor ? selectedView.type : inboxMode}
              setInboxMode={isSupervisor ? undefined : setInboxMode}
              inboxLabel={activeViewLabel}
              threads={threads}
              isLoading={isLoading}
              selectedThreadId={selectedThreadId}
              onSelectThread={onSelectThread}
              isSupervisor={isSupervisor}
              getThreadInboxLabel={getThreadInboxLabel}
              onNewDirectMessage={onNewDirectMessage}
              onCompose={onCompose}
              controlledFilterTab={inboxFilterTab}
              onFilterTabChange={setInboxFilterTab}
              sentThreadIds={sentThreadIds}
              sentLoading={sentLoading}
              draftsCount={userDrafts?.length || 0}
              actualUserId={actualUserId}
              onOpenDraft={onOpenDraft}
              commsTheme={commsTheme}
              onToggleTheme={onToggleCommsTheme}
              onOpenSignature={onOpenSignature}
              isTrashView={isTrashView}
              isJunkView={isJunkView}
              canPurge={canPurge}
              folders={folders}
            />
          </div>
        ) : (
          <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>
            {selectedThread && !isInternal && (
              <ReadingPaneActionBar
                onReply={onReply}
                onReplyAll={onReplyAll}
                onForward={onForward}
                contactPanelOpen={contactPanelOpen}
              />
            )}
            <GHLThreadPanel
              allThreads={threads}
              onOpenThread={onSelectThread}
              thread={selectedThread}
              isInternal={isInternal}
              isSupervisor={isSupervisor}
              onThreadUpdated={onThreadUpdated}
              onComposeNew={onComposeNew}
            />
          </div>
        )}
      </div>
    </>
  );
}