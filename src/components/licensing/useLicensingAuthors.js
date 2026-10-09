import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { listAuthorDirectory } from "@/lib/licensingItemsData";
import { makeLicensingAuthorLabel } from "@/lib/licensingItems";

/**
 * The author-label function for the Licensing screens. Loads only the
 * ids it is given. A SYSTEM-role author (the builder account) renders as
 * "CRM Admin"; while the directory is loading — or if it fails — every author
 * renders as "—", never as a name it could not classify.
 */
export function useLicensingAuthorLabel(ids) {
  const key = useMemo(() => [...new Set((ids || []).filter(Boolean))].sort(), [ids]);
  const { data, isSuccess } = useQuery({
    queryKey: ["licensing-authors", key],
    queryFn: () => listAuthorDirectory(key),
    enabled: key.length > 0,
    staleTime: 5 * 60 * 1000,
  });
  return useMemo(() => {
    if (!isSuccess || !data) return () => "—";
    return makeLicensingAuthorLabel(data.userById, data.roleRows);
  }, [data, isSuccess]);
}
