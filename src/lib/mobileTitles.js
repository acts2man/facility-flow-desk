// Phone top-bar title and Back button rules (src/components/mobile/MobileTopBar.jsx).
//
// A page may set its own title with useMobileTitle("..."). When it does not,
// the bar shows the page's name from the menu (navConfig ALL_NAV_ITEMS), or a
// plain name for a detail page, so no page shows an empty bar.
import { ALL_NAV_ITEMS } from "@/lib/navConfig";

// Detail pages: one record opened from a list. The top bar shows a Back arrow
// on these instead of the menu button. [pattern, title]
const DETAIL_PAGES = [
  [/^\/residents\/[^/]+\/statement\/?$/, "Statement"],
  [/^\/residents\/[^/]+\/face-sheet\/?$/, "Face sheet"],
  [/^\/residents\/[^/]+\/?$/, "Resident"],
  [/^\/leads\/[^/]+\/?$/, "Lead"],
  [/^\/staff\/[^/]+\/?$/, "Staff member"],
  [/^\/support\/[^/]+\/?$/, "Ticket"],
  [/^\/facilities\/[^/]+\/?$/, "Care home"],
  [/^\/rooms\/[^/]+\/?$/, "Room"],
  [/^\/lawsuits\/[^/]+\/?$/, "Lawsuit"],
  [/^\/permits-projects\/[^/]+\/?$/, "Permit or project"],
  [/^\/licensing\/[^/]+\/?$/, "Licensing item"],
  [/^\/activation\/[^/]+\/?$/, "Activation"],
  [/^\/reactivate\/[^/]+\/?$/, "Reactivation"],
  [/^\/backfill\/[^/]+\/?$/, "Backfill"],
  [/^\/team-hub\/article\/[^/]+\/?$/, "Article"],
];

const EXTRA_TITLES = {
  "/": "Home",
  "/alerts": "Alerts",
  "/communications": "Inbox",
  "/account/security": "Sign-in security",
  "/post-payment": "Record payment",
  "/care-home": "Care home",
};

let byPath = null;
function navTitles() {
  if (byPath) return byPath;
  byPath = new Map();
  for (const item of ALL_NAV_ITEMS) {
    if (item?.path && item?.label && !byPath.has(item.path)) byPath.set(item.path, item.label);
  }
  return byPath;
}

export function isDetailPath(pathname = "") {
  return DETAIL_PAGES.some(([re]) => re.test(pathname));
}

export function mobilePageTitle(pathname = "") {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (EXTRA_TITLES[path]) return EXTRA_TITLES[path];
  const hit = DETAIL_PAGES.find(([re]) => re.test(path));
  if (hit) return hit[1];
  return navTitles().get(path) || titleFromPath(path);
}

// Last resort, so a page that is not in the menu still names itself:
// "/time-off" -> "Time off", "/scheduling/board" -> "Scheduling board".
// Id-like parts (uuids, numbers) are dropped.
const ACRONYMS = { hipaa: "HIPAA", ach: "ACH", ivr: "IVR", pcp: "PCP", llc: "LLC", sla: "SLA", crm: "CRM" };
export function titleFromPath(path = "") {
  const words = path
    .split("/")
    .filter((seg) => seg && !/^[0-9a-f-]{16,}$/i.test(seg) && !/^\d+$/.test(seg))
    .join(" ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((w) => ACRONYMS[w.toLowerCase()] || w.toLowerCase());
  if (!words.length) return "";
  const first = words[0];
  words[0] = first === first.toUpperCase() ? first : first[0].toUpperCase() + first.slice(1);
  return words.join(" ");
}
