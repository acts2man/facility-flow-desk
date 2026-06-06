/**
 * Shared hook for building returnTo-aware navigation URLs and back-button labels.
 * Usage in list pages:  const { buildReturnTo } = useReturnTo();
 * Usage in detail pages: const { backPath, backLabel } = useReturnTo();
 */
export function useReturnTo() {
  // Called from a list/parent page when navigating to a detail page
  function buildReturnTo(detailPath) {
    const returnTo = encodeURIComponent(window.location.pathname + window.location.search);
    return `${detailPath}?returnTo=${returnTo}`;
  }

  // Called from a detail page to resolve back button destination + label
  const urlParams = new URLSearchParams(window.location.search);
  const rawReturn = urlParams.get("returnTo");
  const backPath = rawReturn ? decodeURIComponent(rawReturn) : null;

  function getBackLabel(defaultLabel = "Back") {
    if (!backPath) return defaultLabel;
    if (backPath.includes("/pipeline"))       return "Back to Pipeline";
    if (backPath.includes("/care-home"))      return "Back to Care Home";
    if (backPath.includes("/facilities"))     return "Back to Facilities";
    if (backPath.includes("/occupancy"))      return "Back to Occupancy";
    if (backPath.includes("/roster"))         return "Back to Roster";
    if (backPath.includes("/residents"))      return "Back to Residents";
    if (backPath.includes("/backfill"))       return "Back to Backfill";
    if (backPath.includes("/assignments"))    return "Back to Assignments";
    if (backPath.includes("/facility-matching")) return "Back to Facility Matching";
    return "Back";
  }

  return { buildReturnTo, backPath, getBackLabel };
}