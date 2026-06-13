import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";

// Resolves the current logged-in user's id + functional role for stamping
// onto lead_event rows (actor_user_id / actor_role). Mirrors the lookup used
// on the lead detail page: identity from base44.auth.me(), role from the
// FunctionalAssignment table (falling back to the coarse account role).
export function useActor() {
  const { data: user } = useQuery({
    queryKey: ["current-user"],
    queryFn: () => base44.auth.me(),
  });

  const { data: assignments = [] } = useQuery({
    queryKey: ["functional-assignments-me", user?.email],
    queryFn: () => base44.entities.FunctionalAssignment.filter({ user_email: user.email }),
    enabled: !!user?.email,
  });

  return {
    actorUserId: user?.id || null,
    actorRole: assignments[0]?.assigned_role || user?.role || null,
    user: user || null,
  };
}
