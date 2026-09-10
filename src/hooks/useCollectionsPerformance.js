import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { normalizePerformance, EMPTY_PERFORMANCE } from "@/lib/collectionsPerformance";

/**
 * useCollectionsPerformance — the ONE read behind Collections > Performance.
 *
 * `get_collections_performance(p_start, p_end, p_llc)` returns a single jsonb
 * object carrying every figure on the tab: the four KPIs, the weekly recovery
 * series, the outcome distribution, the effort leaderboard and the past-cadence
 * rollup. The screen previously pulled 2,000 cases and 5,000 efforts into the
 * browser and summed them there; it now issues one request and renders what
 * comes back.
 *
 * `p_llc` is the TEXT llc code (`collection_case.llc_id`, e.g. "LLC-0012"), NOT
 * the LLC table's uuid — pass null for "All LLCs".
 *
 * "Recovered" is deliberately narrow: the RPC counts a payment only when the
 * invoice was past due plus its grace period when paid, a non-statement contact
 * was logged on the case within `attribution_days` days before it, and it counts
 * once per payment. This is why it cannot be a client-side sum over payments.
 */
export function collectionsPerformanceQueryKey(start, end, llc) {
  return ["collections-performance", start, end, llc || "all"];
}

export function useCollectionsPerformance({ start, end, llc = null }) {
  const query = useQuery({
    queryKey: collectionsPerformanceQueryKey(start, end, llc),
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_collections_performance", {
        p_start: start,
        p_end: end,
        p_llc: llc,
      });
      if (error) throw error;
      return normalizePerformance(data);
    },
    enabled: !!start && !!end,
    staleTime: 60_000,
  });

  return {
    ...query,
    // A failed or in-flight query still renders a complete, zeroed shape rather
    // than forcing every tile to guard for undefined.
    performance: query.data || EMPTY_PERFORMANCE,
  };
}
