/**
 * MasterCare Long-Term track — the one shared read.
 *
 * Both the card and the Next Best Action banner on the lead page call this with
 * the same query key, so the track is fetched ONCE per lead however many
 * surfaces read it.
 *
 * `enabled` is the caller's gate: pass `isMCLongTermLead(lead, aliases) &&
 * canUseMcLtTrack(functionalRole)`. With it false nothing is requested, so a
 * Recuperative lead, a private-pay lead and a login outside the five roles make
 * no call at all.
 */
import { useQuery } from "@tanstack/react-query";
import { fetchTrack } from "@/lib/mcLongTermTrackApi";
import { readTrackPayload } from "@/lib/mcLongTermTrackView";

export const mcLtTrackQueryKey = (leadId) => ["mc-lt-track", leadId];

export function useMcLtTrack(leadId, enabled) {
  const query = useQuery({
    queryKey: mcLtTrackQueryKey(leadId),
    queryFn: () => fetchTrack(leadId),
    enabled: !!leadId && !!enabled,
    staleTime: 15 * 1000,
  });
  return { ...query, ...readTrackPayload(query.data) };
}
