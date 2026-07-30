import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";

/**
 * Read-only rate-change history for a single billing profile.
 *
 * Backed by the `get_billing_rate_history(p_profile_id uuid)` RPC, which is
 * granted to `authenticated`. The underlying audit_log table is read-restricted
 * by role — the frontend must NEVER query it directly, only through this RPC.
 *
 * Rows come back newest-first from the RPC; the ordering is the database's job,
 * not the client's. Shape per row:
 *   occurred_at  timestamptz
 *   actor_name   text
 *   action       text     'update' | 'insert'
 *   old_rate     numeric  null on 'insert'
 *   new_rate     numeric
 *   rate_type    text     'monthly' | 'daily'
 *   source       text
 *   notes        text
 *
 * The count badge beside the rate field and the expanded history table share
 * this query key, so they resolve to ONE cache entry and ONE request per
 * profile.
 */
export function billingRateHistoryQueryKey(profileId) {
  return ["billing-rate-history", profileId];
}

export function useBillingRateHistory(profileId) {
  return useQuery({
    queryKey: billingRateHistoryQueryKey(profileId),
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_billing_rate_history", {
        p_profile_id: profileId,
      });
      if (error) throw error;
      return Array.isArray(data) ? data : [];
    },
    enabled: !!profileId,
    staleTime: 60_000,
    retry: false,
  });
}
