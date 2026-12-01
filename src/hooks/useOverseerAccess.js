// Calls overseer_portal_my_access() (CONTRACT section 1). Never throws: if the
// RPC is missing (migration not merged) or errors, `access` is null and
// `error` is "not_available" so every screen shows a calm fallback.
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";

export const OVERSEER_ACCESS_KEY = ["overseer-portal-my-access"];

export async function fetchOverseerAccess() {
  try {
    const { data, error } = await supabase.rpc("overseer_portal_my_access");
    if (error || !data || data.ok === false) return null;
    return data;
  } catch {
    return null;
  }
}

/**
 * @param {{enabled?: boolean}} [opts]  pass enabled:false to skip the request (no request, access null)
 * @returns {{loading:boolean, access:object|null, error:string|null, refetch:Function}}
 */
export function useOverseerAccess({ enabled = true } = {}) {
  const q = useQuery({
    queryKey: OVERSEER_ACCESS_KEY,
    queryFn: fetchOverseerAccess,
    enabled,
    staleTime: 60 * 1000,
    retry: false,
  });
  const access = q.data ?? null;
  return {
    loading: enabled && q.isLoading,
    access,
    error: !enabled ? "not_available" : q.isLoading ? null : access ? null : "not_available",
    refetch: q.refetch,
  };
}
export default useOverseerAccess;
