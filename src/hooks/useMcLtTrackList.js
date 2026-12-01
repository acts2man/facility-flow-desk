/**
 * MasterCare Long-Term track — ONE read for a whole screen.
 *
 * The lead page's hook (useMcLtTrack) reads one lead. The pipeline board and
 * the Work list show every open lead at once, so they use this instead: hand it
 * the lead ids on screen and it makes exactly ONE request, whatever the list
 * length, through public.mc_lt_track_list (migration 20261201040612).
 *
 * `enabled` is the caller's gate, the same one the lead page computes:
 * `canUseMcLtTrack(functionalRole)`. With it false NOTHING is requested — no
 * login outside the five roles ever reaches the RPC, which refuses them anyway.
 *
 * WHY THE KEY IS THE NORMALISED ID LIST, NOT THE RAW ARRAY. React Query keys by
 * value, and a fresh array literal with the same contents is still equal by
 * value — but a RE-ORDERED one is not. normalizeLeadIds() drops falsy ids,
 * de-duplicates and sorts, so the Work list's name filter, stage filter and
 * sort order (all of which only ever re-order or narrow what is already
 * fetched) cannot turn into a second request. The caller is expected to pass
 * the page's FULL lead set, not the filtered rows, for the same reason.
 */
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { mcLtTrackList, normalizeLeadIds } from "@/lib/mcLongTermTrackApi";
import { indexTrackList } from "@/lib/mcLongTermTrackView";

export const mcLtTrackListQueryKey = (ids) => ["mc-lt-track-list", ids];

export function useMcLtTrackList(leadIds, enabled) {
  const ids = useMemo(() => normalizeLeadIds(leadIds), [leadIds]);

  const query = useQuery({
    queryKey: mcLtTrackListQueryKey(ids),
    queryFn: () => mcLtTrackList(ids),
    // No ids means nothing to ask about: a lead set with no MasterCare
    // Long-Term lead in it makes no request at all.
    enabled: !!enabled && ids.length > 0,
    staleTime: 30 * 1000,
  });

  const byLead = useMemo(() => indexTrackList(query.data), [query.data]);
  return { ...query, byLead };
}
