import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { listAuthorDirectory } from "@/lib/permitItemsData";
import { makePermitAuthorLabel } from "@/lib/permitItems";

/**
 * The author-label function for the Permits & Projects screens. Loads only the
 * ids it is given. A SYSTEM-role author (the builder account) renders as
 * "CRM Admin"; while the directory is loading — or if it fails — every author
 * renders as "—", never as a name it could not classify.
 */
export function usePermitAuthorLabel(ids) {
  const key = useMemo(() => [...new Set((ids || []).filter(Boolean))].sort(), [ids]);
  const { data, isSuccess } = useQuery({
    queryKey: ["permit-authors", key],
    queryFn: () => listAuthorDirectory(key),
    enabled: key.length > 0,
    staleTime: 5 * 60 * 1000,
  });
  return useMemo(() => {
    if (!isSuccess || !data) return () => "—";
    return makePermitAuthorLabel(data.userById, data.roleRows);
  }, [data, isSuccess]);
}
