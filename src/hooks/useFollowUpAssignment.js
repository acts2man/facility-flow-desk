/**
 * React Query hooks for role-based follow-up assignment. These read the data
 * layer (functional_assignment / note_follow_up) and build on the pure helpers
 * in `src/lib/followUpAssignment.js`.
 */
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import { distinctFunctionalRoles, currentUserRoleList, normalizeFunctionalRole } from "@/lib/followUpAssignment";

/**
 * Live list of distinct assignable functional roles, gathered from
 * `functional_assignment` (union of every assigned_role + additional_roles).
 * Falls back to an empty list if the table can't be read, so the Roles section
 * degrades gracefully rather than crashing the composer for a lower-privileged
 * author.
 * @returns {string[]} canonical role strings, alphabetised by label
 */
export function useAssignableFunctionalRoles() {
  const { data = [] } = useQuery({
    queryKey: ["functional-assignment-roles"],
    queryFn: () => base44.entities.FunctionalAssignment.list().catch(() => []),
    staleTime: 5 * 60 * 1000,
  });
  return useMemo(() => distinctFunctionalRoles(data), [data]);
}

/**
 * The current user's open follow-ups: everything assigned directly to them
 * (`assigned_to_user_id`) UNION everything assigned to any functional role they
 * hold (`assigned_to_role`). The Supabase adapter can't express OR in one query,
 * so this runs two filtered queries and merges by id (the two sets never overlap
 * — the CHECK constraint makes user- and role-assignment mutually exclusive).
 *
 * Role resolution is derived ONCE from the auth session (AuthContext already
 * looked the current user's roles up by email at bootstrap), not per row. Uses
 * the ACTUAL identity — the same real user the "My Follow-ups" surfaces key off
 * — so it is not affected by impersonation.
 *
 * @param {{limit?: number}} [opts]
 * @returns {{followUps: object[], isLoading: boolean, roles: string[]}}
 */
export function useMyOpenFollowUps({ limit = 200 } = {}) {
  const { actualUser, actualFunctionalRole, actualAdditionalRoles } = useAuth();
  const userId = actualUser?.id;

  // Split the held roles into PRIMARY (assigned_role) and ADDITIONAL (backup
  // coverage) so the UI can bucket rows into per-role sections. Both normalised;
  // additional roles exclude the primary so a role held twice isn't double-listed.
  const primaryRole = useMemo(
    () => normalizeFunctionalRole(actualFunctionalRole) || null,
    [actualFunctionalRole],
  );
  const additionalRoles = useMemo(() => {
    const set = new Set();
    for (const r of actualAdditionalRoles || []) {
      const n = normalizeFunctionalRole(r);
      if (n && n !== primaryRole) set.add(n);
    }
    return [...set];
  }, [actualAdditionalRoles, primaryRole]);

  const roles = useMemo(
    () => currentUserRoleList(actualFunctionalRole, actualAdditionalRoles),
    [actualFunctionalRole, actualAdditionalRoles],
  );
  const roleKey = roles.join(",");

  const byUser = useQuery({
    queryKey: ["my-followups", "by-user", userId, limit],
    queryFn: () =>
      base44.entities.NoteFollowUp.filter(
        { assigned_to_user_id: userId, status: "open" }, "due_date", limit,
      ),
    enabled: !!userId,
  });

  const byRole = useQuery({
    queryKey: ["my-followups", "by-role", roleKey, limit],
    queryFn: () =>
      base44.entities.NoteFollowUp.filter(
        { assigned_to_role: { $in: roles }, status: "open" }, "due_date", limit,
      ),
    enabled: !!userId && roles.length > 0,
  });

  const followUps = useMemo(() => {
    const map = new Map();
    for (const f of [...(byUser.data || []), ...(byRole.data || [])]) {
      if (f && !f.deleted_at) map.set(f.id, f);
    }
    return [...map.values()].sort((a, b) =>
      String(a.due_date || "").localeCompare(String(b.due_date || "")),
    );
  }, [byUser.data, byRole.data]);

  return {
    followUps,
    isLoading: byUser.isLoading || (roles.length > 0 && byRole.isLoading),
    roles,
    userId,
    primaryRole,
    additionalRoles,
  };
}
