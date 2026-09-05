import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";

/**
 * The four income columns for one resident, and NOTHING else.
 *
 * Collections screens want one line — "Income: $1,214/mo (SSI)" — next to a
 * name they already have. Pulling a whole resident row for that would drag
 * every clinical, placement and compliance column across the wire inside a
 * list render path, so this reads the projection directly through the Supabase
 * client. The entity adapter (base44.entities.*) always selects "*" and has no
 * column projection, which is exactly what must not happen here.
 *
 * Where a full resident row is ALREADY loaded (CollectionCaseDetail gets one as
 * a prop), do not call this — read the fields off that row and pass
 * `enabled: false`.
 */
export const RESIDENT_INCOME_COLUMNS =
  "id, monthly_income_amount, income_source, income_verified_on, income_notes";

export function residentIncomeQueryKey(residentId) {
  return ["resident-income", residentId];
}

export function useResidentIncome(residentId, { enabled = true } = {}) {
  return useQuery({
    queryKey: residentIncomeQueryKey(residentId),
    queryFn: async () => {
      const { data, error } = await supabase
        .from("resident")
        .select(RESIDENT_INCOME_COLUMNS)
        .eq("id", residentId)
        .maybeSingle();
      if (error) throw error;
      return data || null;
    },
    enabled: !!residentId && enabled,
    staleTime: 5 * 60 * 1000,
  });
}
