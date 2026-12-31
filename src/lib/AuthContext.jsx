import React, { createContext, useState, useContext, useEffect, useRef } from 'react';
import { base44 } from '@/api/base44Client';
import { appParams } from '@/lib/app-params';
import { supabase } from '@/lib/supabaseClient';
// Imported from permissions.js (NOT facilityAccess.js) on purpose:
// facilityAccess.js imports useAuth from this module, so importing from it here
// would create a circular dependency. permissions.js has no such back-edge.
import { FACILITY_SCOPED_ROLES, canViewPayRates, canCreatePayrollAdjustment, payoutPageToken } from '@/lib/permissions';
import { setPayRateVisibility, setAdjustmentAmountVisibility } from '@/lib/payRateVisibility';
import { setDualRoles } from '@/lib/dualRoles';
import { setAdminInboxMember } from '@/lib/adminInboxGrant';
import { clearAllDrafts } from '@/lib/assessmentDraft';
import { releasePhonePushBeforeSignOut, syncPhonePushOwner } from '@/lib/calendarPushApi';

const AuthContext = createContext();

// Legacy functional-role aliases -> canonical permissions.js names. Applied to
// assigned_role + additional_roles during resolution so every downstream
// scope/nav check (which keys off the canonical names) works regardless of how
// the FunctionalAssignment row was stored. Returns null/undefined unchanged so
// the "no role assigned" signal is preserved.
const LEGACY_ROLE_ALIASES = {
  care_home_admin: 'home_admin',
  care_home_director: 'home_director',
  care_home_staff: 'caregiver',
};
function normalizeRole(role) {
  if (!role) return role;
  return LEGACY_ROLE_ALIASES[role] || role;
}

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
  // Roles this login holds in full besides its primary one (public.my_dual_roles()). See src/lib/dualRoles.js.
  const [actualDualRoles, setActualDualRoles] = useState([]);
  // Named Admin team inbox member (public.my_admin_inbox_access()). See src/lib/adminInboxGrant.js.
  const [actualAdminInbox, setActualAdminInbox] = useState(false);
  const [authLoadError, setAuthLoadError] = useState(null);

  // The user being impersonated (or null when not impersonating).
  const [viewAsUser, setViewAsUser] = useState(null);
  const [viewAsFunctionalRole, setViewAsFunctionalRole] = useState(null);
  const [viewAsAdditionalRoles, setViewAsAdditionalRoles] = useState([]);
  const [viewAsAllowedFacilityIds, setViewAsAllowedFacilityIds] = useState(null);
  const [viewAsTabAccess, setViewAsTabAccess] = useState([]);
  // Payroll grants of the person being viewed (payout_pages_for), so "View As" shows their real menu.
  const [viewAsPayoutPageGrants, setViewAsPayoutPageGrants] = useState([]);
  // Side payout pages (Transportation / Placement / Maintenance Payouts) granted to this login in
  // public.payout_page_grant. Empty when the call fails or the function is not deployed yet.
  const [payoutPageGrants, setPayoutPageGrants] = useState([]);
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
    const uid = actualUser?.id;
    if (!uid) { setPayoutPageGrants([]); return undefined; }
    let cancelled = false;
    supabase.rpc("my_payout_pages").then(({ data, error }) => {
      if (cancelled) return;
      setPayoutPageGrants(!error && Array.isArray(data) ? data.filter((p) => typeof p === "string") : []);
    }, () => { if (!cancelled) setPayoutPageGrants([]); });
    return () => { cancelled = true; };
  }, [actualUser?.id]);

  useEffect(() => {
    const vid = viewAsUser?.id;
    setViewAsPayoutPageGrants([]); // never show the previous person's grants while the new answer loads
    if (!vid) return undefined;
    let cancelled = false;
    supabase.rpc("payout_pages_for", { p_user: vid }).then(({ data, error }) => {
      if (cancelled) return;
      setViewAsPayoutPageGrants(!error && Array.isArray(data) ? data.filter((p) => typeof p === "string") : []);
    }, () => { if (!cancelled) setViewAsPayoutPageGrants([]); });
    return () => { cancelled = true; };
  }, [viewAsUser?.id]);

  useEffect(() => {
    let mounted = true;

    const runForSession = async (session) => {
      if (!mounted) return;
      const userId = session?.user?.id || null;
      // a phone's calendar notifications belong to the login that turned them on; another login lets go of them
      syncPhonePushOwner(userId);
      if (userId) {
        if (lastBootstrappedUserId.current === userId) return; // already bootstrapped this session
        lastBootstrappedUserId.current = userId;
        await checkUserAuth();
      } else {
        // SIGNED_OUT / no session — clear auth state.
        lastBootstrappedUserId.current = null;
        clearAllDrafts(); // device-only assessment drafts must not outlive the session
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
        setIsAuthenticated(false);
        setIsLoadingAuth(false);
        return;
      }

      const currentUser = await base44.auth.me();

      // ── Resolve functional role + facility scope from Supabase ──────────────
      // Replaces the old strangler stub that granted everyone app_manager.
      //
      // resolvedFunctionalRole === null means "logged in, no role assigned yet"
      // — the PendingAccess holding-screen signal. It is NEVER defaulted to a
      // role, and a fetch failure is NEVER allowed to fall back to full access.
      let resolvedFunctionalRole;
      let resolvedAdditionalRoles;
      let resolvedFacilityIds;

      // Resolve the FunctionalAssignment for BOTH platform admins and regular
      // users. Previously the admin branch short-circuited to 'app_manager'
      // BEFORE reading the assignment, which flattened a platform admin who
      // also holds a real functional role (e.g. an executive_director whose
      // platform role is 'admin') down to app_manager. We now honor the real
      // assignment; admins only DEFAULT to app_manager when they have no
      // assignment row (or the fetch fails) — preserving the "never locked out"
      // safety net for genuine no-assignment admins like Troy.
      const isPlatformAdmin = currentUser.role === 'admin' || currentUser.is_admin === true;
      try {
        // One FunctionalAssignment per user, keyed by email.
        const assignments = await fetchWithBackoff(
          () => base44.entities.FunctionalAssignment.filter({ user_email: currentUser.email }),
          'FunctionalAssignment.filter',
        );
        const assignment = (Array.isArray(assignments) ? assignments : [])[0] || null;

        if (isPlatformAdmin) {
          // Platform admins are full-access and are NEVER facility-scoped.
          // Honor a real assigned_role if present; otherwise default to
          // app_manager (the no-assignment safety net). facilityIds is forced
          // to null even when the assigned_role is a facility-scoped role.
          resolvedFunctionalRole = assignment?.assigned_role
            ? normalizeRole(assignment.assigned_role)
            : 'app_manager';
          resolvedAdditionalRoles = (assignment?.additional_roles ?? [])
            .map(normalizeRole)
            .filter(Boolean);
          resolvedFacilityIds = null;
        } else {
          resolvedFunctionalRole = normalizeRole(assignment?.assigned_role ?? null);
          resolvedAdditionalRoles = (assignment?.additional_roles ?? [])
            .map(normalizeRole)
            .filter(Boolean);

          // Facility-scoped roles (caregiver / home_admin / home_director) are
          // restricted to their UserFacilityAccess rows; every other role sees
          // all facilities (null). Non-admin here by construction.
          if (resolvedFunctionalRole && FACILITY_SCOPED_ROLES.has(resolvedFunctionalRole)) {
            const access = await fetchWithBackoff(
              () => base44.entities.UserFacilityAccess.filter({ user_email: currentUser.email }),
              'UserFacilityAccess.filter',
            );
            resolvedFacilityIds = (Array.isArray(access) ? access : [])
              .map((r) => r.facility_id)
              .filter(Boolean);
          } else {
            resolvedFacilityIds = null;
          }
        }
      } catch (resolveErr) {
        console.error('[AuthContext] role/facility resolution failed:', resolveErr);
        if (isPlatformAdmin) {
          // Admins must NEVER be locked out by a transient fetch failure — fall
          // back to full app_manager access (mirrors the original short-circuit).
          resolvedFunctionalRole = 'app_manager';
          resolvedAdditionalRoles = [];
          resolvedFacilityIds = null;
        } else {
          // A genuine fetch failure for a non-admin must NOT silently grant
          // full access (that would be a privilege-escalation hole). Surface a
          // retryable error screen and leave role/facility access UNRESOLVED.
          setActualUser(currentUser);
          setIsAuthenticated(true);
          setAuthLoadError({
            phase: 'role_resolution',
            message: 'Could not load your access permissions. Please retry.',
          });
          setIsLoadingAuth(false);
          return;
        }
      }

      // Dual roles (best effort: a failed lookup leaves the primary role only - never widens access).
      try {
        const { data: dualData } = await supabase.rpc('my_dual_roles');
        setActualDualRoles(Array.isArray(dualData) ? dualData : []);
      } catch (dualErr) {
        console.warn('[AuthContext] my_dual_roles lookup failed:', dualErr);
        setActualDualRoles([]);
      }

      // Admin team inbox membership (best effort: a failed lookup means no Admin inbox - never widens access).
      try {
        const { data: adminInboxData } = await supabase.rpc('my_admin_inbox_access');
        setActualAdminInbox(adminInboxData === true);
      } catch (adminInboxErr) {
        console.warn('[AuthContext] my_admin_inbox_access lookup failed:', adminInboxErr);
        setActualAdminInbox(false);
      }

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

    // Supabase sign-out + redirect home (where the <Login/> gate renders). First this phone stops getting this
    // person's calendar notifications (capped at 2 seconds), so the next person to sign in here never gets them.
    releasePhonePushBeforeSignOut().finally(() => base44.auth.logout(true));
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
  // Side payout pages granted in the database to the REAL login; while viewing as someone, THEIR grants.
  // While viewing as someone, their own per-login grants are shown too (tab visibility only; rates follow the role).
  const effectiveTabAccess = isImpersonating
    ? [...viewAsTabAccess, ...viewAsPayoutPageGrants.map(payoutPageToken)]
    : [...(actualUser?.tab_access || []), ...payoutPageGrants.map(payoutPageToken)];
  const canViewAs = canImpersonate(actualUser, actualFunctionalRole);

  // Keep the shared data-layer pay-rate guard in lockstep with the EFFECTIVE
  // functional role (so "View As" a lower role also strips rates). Set
  // SYNCHRONOUSLY during render — not in a useEffect — because child effects run
  // before parent effects, so an effect here could lose the race and briefly ship
  // pay_rate to an authorized page's first query, or (worse) leave the fail-closed
  // default in place. The call is idempotent and derived purely from the role.
  // A full-Payroll grant (payroll_full_grant, read through my_payout_pages) READS rates like the payroll tier, on the
  // REAL login only; it never writes the pay-bearing staff tables (the database refuses that), so writes stay on the role.
  const fullPayrollGrant = !isImpersonating && payoutPageGrants.includes("payroll");
  setPayRateVisibility(canViewPayRates(effectiveFunctionalRole) || fullPayrollGrant, canViewPayRates(effectiveFunctionalRole));
  // Dual roles follow the REAL login only; "view as" shows the primary role alone. Set in render, like the flag above.
  setDualRoles(isImpersonating ? [] : actualDualRoles);
  setAdminInboxMember(isImpersonating ? false : actualAdminInbox);
  // Adjustment AMOUNTS ride a separate flag: an expense against a worker is not
  // a wage, so the seats that record expenses (Home Director / Team Lead) read
  // them while staying fully stripped of rates, gross, net and batch totals.
  // Set here, synchronously, for exactly the reasons above.
  setAdjustmentAmountVisibility(canCreatePayrollAdjustment(effectiveFunctionalRole) || fullPayrollGrant);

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
      actualAdditionalRoles,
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