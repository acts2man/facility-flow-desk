import React, { createContext, useState, useContext, useEffect, useRef } from 'react';
import { base44 } from '@/api/base44Client';
import { appParams } from '@/lib/app-params';
import { supabase } from '@/lib/supabaseClient';

const AuthContext = createContext();

const VIEW_AS_STORAGE_KEY = "sscrm.viewAs";
// Drop a stored impersonation older than this on rehydrate. Prevents the
// "log in and still impersonating" trap that locks an ED into a profile-
// completion dialog they can't escape.
const VIEW_AS_MAX_AGE_MS = 30 * 60 * 1000;

// Canonical role string is "executive_director" (snake_case) — never
// "executive" or "Executive Director". Keep this predicate aligned with
// listImpersonationCandidates / startImpersonation / stopImpersonation /
// logImpersonationPageView so a user who passes the client gate also
// passes every server gate.
const canImpersonate = (actualUser, actualFunctionalRole) =>
  actualFunctionalRole === "executive_director" ||
  actualFunctionalRole === "app_manager" ||
  actualUser?.role === "admin";

const isLovablePreviewHost = () => {
  if (typeof window === "undefined") return false;
  const { hostname } = window.location;
  return hostname.endsWith(".lovableproject.com")
    || hostname.endsWith(".lovableproject-dev.com")
    || hostname === "beta.lovable.dev"
    || hostname.endsWith(".beta.lovable.dev")
    || hostname.startsWith("id-preview--")
    || hostname.startsWith("preview--")
    || (hostname.includes("-preview--") && hostname.endsWith(".lovable.app"));
};

const makePreviewEditorUser = () => ({
  id: "lovable-preview-editor",
  email: "preview@lovable.editor",
  first_name: "Lovable",
  last_name: "Preview",
  full_name: "Lovable Preview",
  role: "admin",
  is_active: true,
  profile_completed: true,
  tab_access: [],
  profile_picture_url: null,
});

// Retry-with-exponential-backoff for 429 (rate-limit) responses during auth
// bootstrap. Matches the 3-attempt pattern used by the global QueryClient. A
// transient 429 here used to be swallowed by an empty catch, leaving the user
// with role=null / allowedFacilityIds=[] for the rest of the session — every
// facility-scoped page would then render blank until a full browser reload.
async function fetchWithBackoff(fn, label) {
  const delays = [1000, 2000, 4000];
  let lastErr;
  for (let i = 0; i <= delays.length; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const status = err?.response?.status ?? err?.status;
      if (status !== 429 || i === delays.length) throw err;
      console.debug(`[AuthContext] ${label} 429, retrying in ${delays[i]}ms (attempt ${i + 1}/${delays.length})`);
      await new Promise((r) => setTimeout(r, delays[i]));
    }
  }
  throw lastErr;
}

export const AuthProvider = ({ children }) => {
  // The actual logged-in user (Troy / Nina). NEVER mutated by impersonation.
  const [actualUser, setActualUser] = useState(null);
  const [actualFunctionalRole, setActualFunctionalRole] = useState(null);
  const [actualAdditionalRoles, setActualAdditionalRoles] = useState([]);
  const [actualAllowedFacilityIds, setActualAllowedFacilityIds] = useState(null);

  // Bootstrap-success flags. These distinguish "FunctionalAssignment fetched
  // successfully, user legitimately has no role" from "fetch errored and we
  // never resolved a role". `isAuthReady` requires BOTH to be true; otherwise
  // dependent queries must stay disabled and the UI must show a retry state
  // instead of empty data.
  const [isRoleResolved, setIsRoleResolved] = useState(false);
  const [isFacilityAccessResolved, setIsFacilityAccessResolved] = useState(false);
  const [authLoadError, setAuthLoadError] = useState(null);

  // The user being impersonated (or null when not impersonating).
  const [viewAsUser, setViewAsUser] = useState(null);
  const [viewAsFunctionalRole, setViewAsFunctionalRole] = useState(null);
  const [viewAsAdditionalRoles, setViewAsAdditionalRoles] = useState([]);
  const [viewAsAllowedFacilityIds, setViewAsAllowedFacilityIds] = useState(null);
  const [viewAsTabAccess, setViewAsTabAccess] = useState([]);
  const [impersonationLogId, setImpersonationLogId] = useState(null);

  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [isLoadingAuth, setIsLoadingAuth] = useState(true);
  // Base44's /api/apps/public probe is gone — there are no public settings to
  // load off-platform, so this is never "loading".
  const [isLoadingPublicSettings, setIsLoadingPublicSettings] = useState(false);
  const [authError, setAuthError] = useState(null);
  // Static stand-in for the Base44 public-settings payload. Shape preserved so
  // consumers reading appPublicSettings keep working.
  const [appPublicSettings, setAppPublicSettings] = useState({ id: appParams.appId, public_settings: {} }); // Contains only { id, public_settings }
  const [hasInitialized, setHasInitialized] = useState(false);

  // Tracks the Supabase user id we last ran the bootstrap for, so the initial
  // getSession() and the onAuthStateChange INITIAL_SESSION event don't run the
  // bootstrap twice for the same session.
  const lastBootstrappedUserId = useRef(null);

  useEffect(() => {
    let mounted = true;

    const runForSession = async (session) => {
      if (!mounted) return;
      const userId = session?.user?.id || null;
      if (userId) {
        if (lastBootstrappedUserId.current === userId) return; // already bootstrapped this session
        lastBootstrappedUserId.current = userId;
        await checkUserAuth();
      } else {
        if (isLovablePreviewHost()) {
          await checkUserAuth();
          return;
        }
        // SIGNED_OUT / no session — clear auth state.
        lastBootstrappedUserId.current = null;
        setActualUser(null);
        setIsAuthenticated(false);
        setIsLoadingAuth(false);
      }
    };

    // Initial session read on mount.
    supabase.auth.getSession().then(({ data: { session } }) => {
      runForSession(session);
    });

    // React to sign-in / sign-out.
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      runForSession(session);
    });

    return () => {
      mounted = false;
      subscription?.unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Retained for context-API compatibility. The Base44 public-settings probe is
  // gone; the auth bootstrap now runs from the Supabase session listener above.
  // Callers that invoke checkAppState() simply re-run the bootstrap.
  const checkAppState = async () => {
    await checkUserAuth();
  };

  const checkUserAuth = async () => {
    try {
      // Now check if the user is authenticated
      console.debug("[AuthContext] auth bootstrap: fetch start");
      setIsLoadingAuth(true);
      setAuthLoadError(null);
      setIsRoleResolved(false);
      setIsFacilityAccessResolved(false);

      // No Supabase session => not authenticated. The <Login/> gate renders.
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        if (isLovablePreviewHost()) {
          const previewUser = makePreviewEditorUser();
          setActualFunctionalRole('app_manager');
          setActualAdditionalRoles([]);
          setActualAllowedFacilityIds(null);
          setIsRoleResolved(true);
          setIsFacilityAccessResolved(true);
          setActualUser(previewUser);
          setIsAuthenticated(true);
          setIsLoadingAuth(false);
          setAuthError(null);
          return;
        }
        setIsAuthenticated(false);
        setIsLoadingAuth(false);
        return;
      }

      const currentUser = await base44.auth.me();

      // STRANGLER STEP: the User / FunctionalAssignment / UserFacilityAccess
      // tables are not yet populated in Supabase, so we skip those fetches and
      // grant the authenticated user full access (app_manager, no facility
      // scoping). This keeps the app behaviorally identical for a full-access
      // user while auth runs entirely off-platform.
      const resolvedFunctionalRole = 'app_manager';
      const resolvedAdditionalRoles = [];
      const resolvedFacilityIds = null;

      setActualFunctionalRole(resolvedFunctionalRole);
      setActualAdditionalRoles(resolvedAdditionalRoles);
      setIsRoleResolved(true);
      console.debug("[AuthContext] auth bootstrap: role resolved", resolvedFunctionalRole);

      setActualAllowedFacilityIds(resolvedFacilityIds);
      setIsFacilityAccessResolved(true);
      console.debug("[AuthContext] auth bootstrap: facility access resolved", resolvedFacilityIds);

      setActualUser(currentUser);
      setIsAuthenticated(true);
      setIsLoadingAuth(false);
      console.debug("[AuthContext] auth bootstrap: isAuthReady=true");

      // Restore impersonation session from sessionStorage if present and the
      // actual user still has permission to impersonate. Demoted users are
      // dropped silently (security requirement #4). Stale sessions (older
      // than VIEW_AS_MAX_AGE_MS) are also dropped — this is the fail-safe
      // for the "log out, log back in later, still impersonating" trap.
      try {
        const raw = sessionStorage.getItem(VIEW_AS_STORAGE_KEY);
        if (raw) {
          const stored = JSON.parse(raw);
          const startedAt = Number(stored?.started_at) || 0;
          const age = startedAt ? Date.now() - startedAt : Infinity;
          const isFresh = age < VIEW_AS_MAX_AGE_MS;
          if (
            stored?.target_id &&
            stored?.log_id &&
            isFresh &&
            canImpersonate(currentUser, resolvedFunctionalRole)
          ) {
            await hydrateViewAsUser(stored.target_id, stored.log_id);
          } else {
            if (!isFresh) {
              console.warn("[AuthContext] Dropping stale view-as session (age:", age, "ms)");
            }
            sessionStorage.removeItem(VIEW_AS_STORAGE_KEY);
          }
        }
      } catch {
        sessionStorage.removeItem(VIEW_AS_STORAGE_KEY);
      }
    } catch (error) {
      console.error('User auth check failed:', error);
      setIsLoadingAuth(false);
      setIsAuthenticated(false);
      
      // If user auth fails, it might be an expired token
      if (error.status === 401 || error.status === 403) {
        setAuthError({
          type: 'auth_required',
          message: 'Authentication required'
        });
      }
    }
  };

  const logout = () => {
    try { sessionStorage.removeItem(VIEW_AS_STORAGE_KEY); } catch { /* noop */ }
    setActualUser(null);
    setViewAsUser(null);
    setViewAsFunctionalRole(null);
    setViewAsAllowedFacilityIds(null);
    setViewAsTabAccess([]);
    setImpersonationLogId(null);
    setIsAuthenticated(false);

    // Supabase sign-out + redirect home (where the <Login/> gate renders).
    base44.auth.logout(true);
  };

  // Load a user record + their functional role + facility access into the
  // viewAs slots. Used both when starting a new session and when restoring one
  // from sessionStorage on page load.
  //
  // Goes through the getImpersonationContext backend function (service role)
  // rather than direct base44.entities.User.filter calls. Base44 row-level
  // security restricts those for platform "user" accounts, so Executive
  // Directors (who are platform "user") got back nothing and the hydration
  // silently no-op'd — the picker call succeeded but the UI never switched.
  const hydrateViewAsUser = async (targetId, logId) => {
    try {
      const res = await base44.functions.invoke("getImpersonationContext", { target_id: targetId });
      const data = res?.data;
      const target = data?.target;
      if (!target) {
        console.warn("[AuthContext] hydrateViewAsUser: target missing in response", data);
        sessionStorage.removeItem(VIEW_AS_STORAGE_KEY);
        return;
      }
      const targetUser = {
        ...target,
        full_name: target.full_name || [target.first_name, target.last_name].filter(Boolean).join(" ") || target.email || target.id,
      };
      setViewAsUser(targetUser);
      setViewAsFunctionalRole(data?.functional_role ?? null);
      setViewAsAdditionalRoles(Array.isArray(data?.additional_roles) ? data.additional_roles : []);
      setViewAsAllowedFacilityIds(Array.isArray(data?.allowed_facility_ids) ? data.allowed_facility_ids : []);
      setViewAsTabAccess(Array.isArray(target?.tab_access) ? target.tab_access : []);
      setImpersonationLogId(logId);
    } catch (e) {
      // SDK throws axios-style; surface the backend's reason if present.
      const detail =
        e?.response?.data?.message ||
        e?.response?.data?.error ||
        e?.message || e;
      console.error("Failed to hydrate view-as user:", detail);
      sessionStorage.removeItem(VIEW_AS_STORAGE_KEY);
    }
  };

  const startViewAs = async (targetUserId) => {
    if (!actualUser) throw new Error("Not authenticated");
    if (!canImpersonate(actualUser, actualFunctionalRole)) {
      throw new Error("Not authorized to impersonate users");
    }
    if (targetUserId === actualUser.id) {
      throw new Error("Cannot view as yourself");
    }
    // Backend enforces the same check and creates the audit log.
    let data;
    try {
      const res = await base44.functions.invoke("startImpersonation", { target_id: targetUserId });
      data = res?.data;
    } catch (e) {
      // The Base44 SDK rejects with an axios-style error; the function's
      // JSON body (with the real reason) is on `e.response.data`.
      const detail =
        e?.response?.data?.message ||
        e?.response?.data?.error ||
        e?.data?.message ||
        e?.data?.error ||
        e?.message ||
        "Failed to start impersonation";
      throw new Error(detail);
    }
    if (!data?.log_id || !data?.target) {
      throw new Error(data?.message || data?.error || "Failed to start impersonation");
    }
    sessionStorage.setItem(VIEW_AS_STORAGE_KEY, JSON.stringify({
      target_id: data.target.id,
      log_id: data.log_id,
      started_at: Date.now(),
    }));
    await hydrateViewAsUser(data.target.id, data.log_id);
  };

  const stopViewAs = async () => {
    const logId = impersonationLogId;
    sessionStorage.removeItem(VIEW_AS_STORAGE_KEY);
    setViewAsUser(null);
    setViewAsFunctionalRole(null);
    setViewAsAdditionalRoles([]);
    setViewAsAllowedFacilityIds(null);
    setViewAsTabAccess([]);
    setImpersonationLogId(null);
    if (logId) {
      try {
        await base44.functions.invoke("stopImpersonation", { log_id: logId });
      } catch (e) {
        // Best-effort — UI state is already cleared.
        console.error("Failed to mark impersonation log as ended:", e);
      }
    }
  };

  const navigateToLogin = () => {
    // Unauthenticated users get the in-app <Login/> gate; just route home.
    window.location.assign('/');
  };

  // Retry the auth bootstrap after a failure. The previous "auth runs once
  // then never again" behavior (gated by hasInitialized) meant a transient
  // 429 during initial load left the user permanently broken until a full
  // browser reload. Exposing this lets the loading-screen retry button
  // re-run the bootstrap without a reload.
  const retryAuthBootstrap = async () => {
    setAuthLoadError(null);
    await checkUserAuth();
  };

  const isImpersonating = !!viewAsUser;
  const effectiveUser = viewAsUser || actualUser;
  const effectiveFunctionalRole = isImpersonating ? viewAsFunctionalRole : actualFunctionalRole;
  const effectiveAdditionalRoles = isImpersonating ? viewAsAdditionalRoles : actualAdditionalRoles;
  const effectiveAllowedFacilityIds = isImpersonating ? viewAsAllowedFacilityIds : actualAllowedFacilityIds;
  const effectiveTabAccess = isImpersonating ? viewAsTabAccess : (actualUser?.tab_access || []);
  const canViewAs = canImpersonate(actualUser, actualFunctionalRole);

  // True only after the auth bootstrap finished SUCCESSFULLY (role + facility
  // access actually fetched, not silently defaulted on error). Dependent
  // queries that filter on functionalRole / allowedFacilityIds MUST gate on
  // this — otherwise they fire with role=null / allowedFacilityIds=null, get
  // back data that gets cached + then the scope flips when bootstrap finally
  // resolves, producing the "tab loads briefly then blanks" symptom.
  const isAuthReady =
    isAuthenticated && !isLoadingAuth && !authLoadError && isRoleResolved && isFacilityAccessResolved;

  // ---------------------------------------------------------------------
  // Architectural rule for everything below:
  //
  //   ROUTING / GATES  → read actualUser / actualFunctionalRole.
  //                      "Can the real human at the keyboard see the app
  //                      shell at all?" Examples: UnderConstruction gate,
  //                      OnboardingModal, account-suspended splash.
  //
  //   PROFILE WRITES   → read actualUser. Writes that hit auth.updateMe or
  //                      User.update(user.id) must always target the real
  //                      identity (or refuse during impersonation).
  //
  //   DATA / VIEWS     → read user (== effectiveUser) and functionalRole.
  //                      "What does the impersonated user see?" Examples:
  //                      thread filters, dashboard content, alert banners,
  //                      facility scoping, sidebar display name.
  //
  // `user` is intentionally aliased to effectiveUser for backwards
  // compatibility, but every new gate should explicitly read actualUser.
  // ---------------------------------------------------------------------
  return (
    <AuthContext.Provider value={{
      // Effective identity — what the rest of the app should treat as
      // "current user" for queries, filters, and UI.
      user: effectiveUser,
      functionalRole: effectiveFunctionalRole,
      additionalRoles: effectiveAdditionalRoles,
      allowedFacilityIds: effectiveAllowedFacilityIds,
      tabAccess: effectiveTabAccess,

      // Real identity — used for permission checks and routing gates
      // (NEVER use effectiveUser to decide what the impersonator is
      // allowed to do, and NEVER gate the app shell on effectiveUser).
      actualUser,
      actualFunctionalRole,
      actualAllowedFacilityIds,
      effectiveUser,

      // Impersonation controls
      viewAsUser,
      isImpersonating,
      isReadOnly: isImpersonating,
      canViewAs,
      startViewAs,
      stopViewAs,
      impersonationLogId,

      isAuthenticated,
      isLoadingAuth,
      isLoadingPublicSettings,
      authError,

      // Bootstrap readiness — distinct from `isLoadingAuth` because the
      // bootstrap loads role + facility access AFTER auth.me() resolves.
      // `isAuthReady` is true only when both are fetched successfully;
      // `authLoadError` carries the failure phase + message and only the
      // retry path clears it.
      isAuthReady,
      authLoadError,
      retryAuthBootstrap,

      appPublicSettings,
      logout,
      navigateToLogin,
      checkAppState
    }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useReadOnlyMode = () => {
  const { isReadOnly } = useAuth();
  return isReadOnly;
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};