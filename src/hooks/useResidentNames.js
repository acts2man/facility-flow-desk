import { useCallback, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { chunk, residentLabel, residentNameMap } from "@/lib/bedLeasePayoutActions";

/**
 * Resolve resident ids to names for the bed-lease payout screens.
 *
 * Looks every id up in `resident` directly (any status, so discharged and
 * cross-home residents resolve too), in chunks so the `id IN (...)` request
 * never grows past URL limits. `nameFor(id)` falls back to "Unknown resident";
 * it never returns part of the id.
 */
export function useResidentNames(ids) {
  const key = useMemo(() => [...new Set((ids || []).filter(Boolean))].sort(), [ids]);

  const { data: rows = [] } = useQuery({
    queryKey: ["bl-resident-names", key],
    enabled: key.length > 0,
    staleTime: 60_000,
    queryFn: async () => {
      const pages = await Promise.all(
        chunk(key).map(part => base44.entities.Resident.filter({ id: { $in: part } }, "", part.length)),
      );
      return pages.flat();
    },
  });

  const nameById = useMemo(() => residentNameMap(rows), [rows]);
  const statusById = useMemo(() => {
    const m = {};
    for (const r of rows) if (r?.id) m[r.id] = r.status;
    return m;
  }, [rows]);
  const nameFor = useCallback(rid => residentLabel(nameById, rid), [nameById]);

  return { nameById, statusById, nameFor };
}
