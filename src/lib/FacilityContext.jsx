import React, { createContext, useContext, useState, useEffect, useMemo, useCallback, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { useFacilityAccess } from "@/lib/facilityAccess";
import { CARE_HOME_ROLES } from "@/lib/navConfig";
import { isCareHomeFacility } from "@/lib/myHomesNav";

// ─── Active-facility switcher context ────────────────────────────────────────
//
// Holds the set of homes the current user can access ("My Homes") plus the
// single "active" home the sidebar / dashboard switcher points at. Modeled on
// finance/LLCContext.jsx but PERSISTENT: the active id survives navigation
// (the provider is mounted above the router outlet in AuthenticatedApp so it
// never unmounts) and survives reloads within the session (sessionStorage).
//
// The home set is resolved from useFacilityAccess():
//   allowedFacilityIds === null  → unrestricted → all ACTIVE facilities
//                                   (home_director and other non-scoped roles)
//   allowedFacilityIds === [ids] → only those facilities
//                                   (home_admin, via user_facility_access)
//
// We deliberately DO NOT auto-select facilities[0]. That silent auto-pick is
// the CaregiverPortal.jsx:79-84 bug this switcher replaces — it made a scoped
// user land on an arbitrary home. Seeding comes only from an explicit URL
// ?facility_id= or a previously-persisted selection that is still in scope.

export const ACTIVE_FACILITY_STORAGE_KEY = "ssc.activeFacilityId";

// A facility counts as active unless it carries an explicit non-active status.
// (Facilities are marked active via `status: "active"`; rows without a status
// field are treated as active so we never hide a home on a missing field.)
export function isActiveFacility(f) {
  return !f?.status || f.status === "active";
}

// Resolve the visible home set from the raw facility list + the user's access
// scope. My Homes lists CARE HOMES ONLY (facility_type === 'main', via
// isCareHomeFacility), so bed_lease and room_and_board are excluded up front
// regardless of scope — the sidebar, mobile drawer, and dashboard card all
// inherit this from here. null scope → all active care homes; array scope →
// only the scoped care homes.
export function resolveMyFacilities(facilities, allowedFacilityIds) {
  if (!Array.isArray(facilities)) return [];
  const careHomes = facilities.filter(isCareHomeFacility);
  if (allowedFacilityIds == null) return careHomes.filter(isActiveFacility);
  const set = allowedFacilityIds instanceof Set ? allowedFacilityIds : new Set(allowedFacilityIds);
  return careHomes.filter((f) => set.has(f.id));
}

// Choose the initial active facility id. URL wins over stored; both must be in
// the allowed set. Returns null when neither qualifies — NEVER facilities[0].
export function pickInitialFacilityId({ urlFacilityId, storedFacilityId, allowedIds }) {
  const set = allowedIds instanceof Set ? allowedIds : new Set(allowedIds || []);
  if (urlFacilityId && set.has(urlFacilityId)) return urlFacilityId;
  if (storedFacilityId && set.has(storedFacilityId)) return storedFacilityId;
  return null;
}

// Evict the active id if it is no longer in the allowed set (scope revoked /
// facility deactivated) → fall back to no selection.
export function evictActiveFacilityId(activeFacilityId, allowedIds) {
  if (!activeFacilityId) return null;
  const set = allowedIds instanceof Set ? allowedIds : new Set(allowedIds || []);
  return set.has(activeFacilityId) ? activeFacilityId : null;
}

// Persistence helpers — storage is injected so they unit-test without a DOM.
export function readStoredFacilityId(storage) {
  try {
    return storage?.getItem?.(ACTIVE_FACILITY_STORAGE_KEY) || null;
  } catch {
    return null;
  }
}
export function writeStoredFacilityId(storage, id) {
  try {
    if (id) storage?.setItem?.(ACTIVE_FACILITY_STORAGE_KEY, id);
    else storage?.removeItem?.(ACTIVE_FACILITY_STORAGE_KEY);
  } catch {
    /* sessionStorage may be unavailable (private mode / SSR) — non-fatal */
  }
}

const FacilityCtx = createContext(null);

function getSessionStorage() {
  try {
    return typeof window !== "undefined" ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

export function FacilityProvider({ children }) {
  const { functionalRole } = useAuth();
  const { allowedFacilityIds, isReady } = useFacilityAccess();
  const isCaregiver = CARE_HOME_ROLES.has(functionalRole);
  const [searchParams, setSearchParams] = useSearchParams();

  // Facilities list — shared cache key with the dashboards / other pages, so
  // react-query dedupes. Skipped for caregivers (they never see My Homes).
  const { data: facilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
    enabled: isReady && !isCaregiver,
    staleTime: 5 * 60 * 1000,
  });

  const myFacilities = useMemo(
    () => (isReady ? resolveMyFacilities(facilities, allowedFacilityIds) : []),
    [isReady, facilities, allowedFacilityIds]
  );
  const allowedIdSet = useMemo(() => new Set(myFacilities.map((f) => f.id)), [myFacilities]);

  const [activeFacilityId, setActiveFacilityIdState] = useState(null);
  const seededRef = useRef(false);

  // Seed ONCE, after the home set has resolved, from URL ?facility_id= then
  // sessionStorage — validated against scope. Never auto-picks facilities[0].
  useEffect(() => {
    if (seededRef.current) return;
    if (!isReady || myFacilities.length === 0) return;
    seededRef.current = true;
    const seed = pickInitialFacilityId({
      urlFacilityId: searchParams.get("facility_id"),
      storedFacilityId: readStoredFacilityId(getSessionStorage()),
      allowedIds: allowedIdSet,
    });
    if (seed) {
      setActiveFacilityIdState(seed);
      writeStoredFacilityId(getSessionStorage(), seed);
    }
  }, [isReady, myFacilities, allowedIdSet, searchParams]);

  // Evict a now-invalid active id (scope revoked / facility deactivated). Guard
  // on facilities-loaded so a transient empty fetch can't wrongly clear it.
  useEffect(() => {
    if (!isReady || facilities.length === 0) return;
    const next = evictActiveFacilityId(activeFacilityId, allowedIdSet);
    if (next !== activeFacilityId) {
      setActiveFacilityIdState(next);
      writeStoredFacilityId(getSessionStorage(), next);
    }
  }, [activeFacilityId, allowedIdSet, isReady, facilities.length]);

  const setActiveFacility = useCallback(
    (id) => {
      const next = id || null;
      setActiveFacilityIdState(next);
      writeStoredFacilityId(getSessionStorage(), next);
      // Reflect the selection in the URL param without a full navigation, so a
      // reload / share keeps the active home. `replace` avoids polluting history.
      setSearchParams(
        (prev) => {
          const params = new URLSearchParams(prev);
          if (next) params.set("facility_id", next);
          else params.delete("facility_id");
          return params;
        },
        { replace: true }
      );
    },
    [setSearchParams]
  );

  const activeFacility = useMemo(
    () => myFacilities.find((f) => f.id === activeFacilityId) || null,
    [myFacilities, activeFacilityId]
  );

  const value = useMemo(
    () => ({ myFacilities, activeFacilityId, activeFacility, setActiveFacility, isReady }),
    [myFacilities, activeFacilityId, activeFacility, setActiveFacility, isReady]
  );

  return <FacilityCtx.Provider value={value}>{children}</FacilityCtx.Provider>;
}

export function useFacility() {
  const ctx = useContext(FacilityCtx);
  if (!ctx) throw new Error("useFacility must be used within FacilityProvider");
  return ctx;
}
