import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/lib/AuthContext";
import { canViewSecurityPolicies } from "@/lib/permissions";
import { getPolicyAccess } from "@/lib/securityPoliciesApi";
import { policyAccessView } from "@/lib/securityPolicies";

export const SECURITY_POLICY_ACCESS_KEY = ["security-policies", "access"];

/**
 * The menu item and the screen both ask the database what this login may see.
 * The query runs only for an executive seat, so nobody else makes a request.
 * Until the answer arrives (or if it fails) the menu item stays hidden.
 */
export function useSecurityPolicyAccess() {
  const { functionalRole, user, isImpersonating } = useAuth();
  const seat = canViewSecurityPolicies(functionalRole);
  const q = useQuery({
    // Scoped to the login: a different person in the same tab never sees this one's cached answer.
    queryKey: [...SECURITY_POLICY_ACCESS_KEY, user?.id ?? null],
    queryFn: getPolicyAccess,
    enabled: seat,
    staleTime: 60_000,
    retry: false,
  });
  const view = policyAccessView(seat ? q.data : null);
  return { ...view, seat, isImpersonating: !!isImpersonating, isLoading: seat && q.isLoading, isError: q.isError };
}
