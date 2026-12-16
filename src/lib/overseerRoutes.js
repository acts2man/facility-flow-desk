// One route check for every Administrator Overseer link: the phone tab bar, the phone Today screen and the
// phone My Homes list. It asks the SAME question the router guard asks (canAccess, in Layout.jsx, with the
// location's pathname) and, on top of that, requires the path to be on the overseer's own list, so a page a
// blanket rule happens to open is never linked by accident.
import { canAccess } from "@/lib/permissions";
import { OVERSEER_ROLE, OVERSEER_ROUTE_ALLOW_LIST, OVERSEER_ALWAYS_OPEN_PATHS } from "@/lib/overseerAccess";

/** "/care-home?facility_id=1#x" -> "/care-home". The router guard checks location.pathname, which has no query or hash. */
export function pathOnly(to) {
  const s = String(to || "");
  const cut = s.search(/[?#]/);
  return cut === -1 ? s : s.slice(0, cut);
}

function matchesPattern(pattern, path) {
  if (pattern === path) return true;
  const re = pattern.replace(/:[^/]+/g, "[^/]+");
  return new RegExp(`^${re}$`).test(path);
}

/** True when `path` (no query) is on the overseer's list or is one of the pages every role may open. */
export function onOverseerList(path) {
  return [...OVERSEER_ROUTE_ALLOW_LIST, ...OVERSEER_ALWAYS_OPEN_PATHS].some((p) => matchesPattern(p, path));
}

/**
 * May an Administrator Overseer open this link? Both the overseer list and the router's own check must say yes.
 * platformRole "user", no additional roles and no tab grants: the narrowest overseer login, so nothing is assumed.
 */
export function overseerCanOpen(to) {
  const path = pathOnly(to);
  if (!path.startsWith("/")) return false;
  return onOverseerList(path) && canAccess(OVERSEER_ROLE, "user", path, [], []);
}
