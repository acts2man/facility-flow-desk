import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { listAuthorDirectory } from "@/lib/legalCasesData";
import { makeLegalAuthorLabel } from "@/lib/legalCases";

/**
 * The author-label function for the Lawsuits screens. Loads only the ids it is
 * given. A SYSTEM-role author (the builder account) renders as "CRM Admin";
 * while the directory is loading — or if it fails — every author renders as
 * "—", never as a name it could not classify.
 */
export function useLegalAuthorLabel(ids) {
  const key = useMemo(() => [...new Set((ids || []).filter(Boolean))].sort(), [ids]);
  const { data, isSuccess } = useQuery({
    queryKey: ["legal-authors", key],
    queryFn: () => listAuthorDirectory(key),
    enabled: key.length > 0,
    staleTime: 5 * 60 * 1000,
  });
  return useMemo(() => {
    if (!isSuccess || !data) return () => "—";
    return makeLegalAuthorLabel(data.userById, data.roleRows);
  }, [data, isSuccess]);
}
