// The Tuesday / Wednesday ranking for the overseer's Today tab. Two gates, both closed by default:
//   1. the page switch page_open.today_rhythm (overseer_rules_public); while it is not "true" NO ranking request is made, and
//   2. the ranking itself: any error, refusal or malformed answer is `null`.
// `null` means "draw nothing extra": the plain list of her homes is drawn by the Today screens either way, so this hook can never
// blank the screen. The transport is injectable so it can be exercised without a database.
import { useQuery } from "@tanstack/react-query";
import { useOverseerRules } from "@/hooks/useOverseerRules";
import { overseerTuesdayRanking } from "@/lib/overseerPortalApi";
import { normalizeRhythm, todayRhythmOpen } from "@/lib/overseerTodayRhythm";

export const TODAY_RHYTHM_KEY = ["overseer-today-rhythm"];

/** The real call. Never throws: anything but a well-formed answer is null. */
export async function fetchRhythm(transport = overseerTuesdayRanking) {
  try {
    return normalizeRhythm(await transport());
  } catch {
    return null;
  }
}

/**
 * @param {{refreshKey?: number, transport?: Function}} [opts]  refreshKey: bump it (after she submits a walkthrough) to re-rank
 * @returns {{rhythm: object|null, open: boolean}}
 */
export function useTodayRhythm({ refreshKey = 0, transport } = {}) {
  const { rules } = useOverseerRules();
  const open = todayRhythmOpen(rules);
  const q = useQuery({
    queryKey: [...TODAY_RHYTHM_KEY, refreshKey],
    queryFn: () => fetchRhythm(transport),
    enabled: open,
    staleTime: 0,
    retry: false,
  });
  return { open, rhythm: open ? (q.data ?? null) : null };
}
export default useTodayRhythm;
