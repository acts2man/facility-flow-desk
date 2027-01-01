import { Link, useLocation } from "react-router-dom";
import {
  Home as HomeIcon, Users, CheckSquare, CalendarDays, Bed,
  Bell, Kanban, MoreHorizontal, Building2, Mail, HandCoins, ClipboardCheck, UserX, MessageSquare,
} from "lucide-react";
import { useAuth } from "@/lib/AuthContext";
import { canAccess } from "@/lib/permissions";
import { useMobileDrawer } from "@/contexts/MobileDrawerContext";
import { useCalendarOpen } from "@/hooks/useCalendarOpen";
import { CALENDAR_PATH } from "@/lib/overseerCalendar";
import ChatUnreadBadge from "@/components/communications/ChatUnreadBadge";

// Phone tab bar, by PRIMARY functional role (2026-12-15 redesign: every office
// seat gets Tasks, the seats that live in email get the Inbox, and no seat is
// handed tabs for another department's work):
//   caregiver                                  -> Caregiver tabs (sections of /)
//   home_overseer (Administrator Overseer)     -> Overseer tabs
//   placement_agent                            -> Placement: Home, Leads, Inbox, Tasks
//   resident_services_coordinator              -> Resident services: Home, Residents, Leads, Tasks
//   accounting_manager                         -> Accounting: Home, Tasks, Collections, Inbox
//   app_manager, executive_director,
//     office_manager, it_department            -> Executive: Home, Tasks, Inbox, Residents
//   home_director, home_admin,
//     compliance_manager, null / unrecognized  -> Administrator: Home, Residents, Tasks, Occupancy
// Every set ends with More (the full menu). The bar shows only the tabs the
// person's role can open (canAccess, the same check the router makes), and
// fills a refused slot from FALLBACK_TABS, so a tab never leads to "Access
// Denied". Tabs change NAVIGATION only; nobody's access changes here.
//
// Each tab is { key, label, icon, to } where `to` is either a route path or
// the sentinel "__drawer__" which opens the MobileDrawer instead of navigating.
// `to` may include a query string (e.g. "/?section=todo") for caregiver
// sections.
const DRAWER_TAB = { key: "more", label: "More", icon: MoreHorizontal, to: "__drawer__" };

const HOME = { key: "home", label: "Home", icon: HomeIcon, to: "/" };
const TASKS = { key: "tasks", label: "Tasks", icon: CheckSquare, to: "/tasks" };
const INBOX = { key: "inbox", label: "Inbox", icon: Mail, to: "/communications" };
const RESIDENTS = { key: "residents", label: "Residents", icon: Users, to: "/residents" };
const OCCUPANCY = { key: "occupancy", label: "Occupancy", icon: Bed, to: "/occupancy" };
const LEADS = { key: "leads", label: "Leads", icon: Kanban, to: "/pipeline" };
const COLLECTIONS = { key: "collections", label: "Collections", icon: HandCoins, to: "/finance-collections" };
const ALERTS = { key: "alerts", label: "Alerts", icon: Bell, to: "/alerts" };
const TIMECARDS = { key: "timecards", label: "Timecards", icon: ClipboardCheck, to: "/timecard-approval" };
const ATTENDANCE = { key: "attendance", label: "Attendance", icon: UserX, to: "/attendance-alerts" };

const CAREGIVER_TABS = [
  { key: "home",      label: "Home",      icon: HomeIcon,     to: "/?section=overview" },
  { key: "residents", label: "Residents", icon: Users,        to: "/?section=residents" },
  { key: "tasks",     label: "Tasks",     icon: CheckSquare,  to: "/?section=todo" },
  { key: "schedule",  label: "Schedule",  icon: CalendarDays, to: "/?section=schedule" },
  DRAWER_TAB,
];

const ADMINISTRATOR_TABS = [HOME, RESIDENTS, TASKS, OCCUPANCY, DRAWER_TAB];
const PLACEMENT_TABS = [HOME, LEADS, INBOX, TASKS, DRAWER_TAB];
const RESIDENT_SERVICES_TABS = [HOME, RESIDENTS, LEADS, TASKS, DRAWER_TAB];
const ACCOUNTING_TABS = [HOME, TASKS, COLLECTIONS, INBOX, DRAWER_TAB];
const EXECUTIVE_TABS = [HOME, TASKS, INBOX, RESIDENTS, DRAWER_TAB];

// A slot the role cannot open is filled from here, in order, skipping any
// tab already on the bar.
export const FALLBACK_TABS = Object.freeze([TASKS, ALERTS, RESIDENTS, OCCUPANCY, TIMECARDS, ATTENDANCE]);

// Administrator Overseer (My Homes overseer portal). Every `to` must pass overseerCanOpen() (src/lib/overseerRoutes.js), the
// same route check the router guard makes for her; src/lib/__tests__/overseerPhoneShell.dom.test.jsx fails otherwise. /tasks is
// opened to every role by canAccess(); the other three paths are on OVERSEER_ROUTE_ALLOW_LIST.
const OVERSEER_TABS = [
  { key: "today",     label: "Today",     icon: HomeIcon,    to: "/" },
  { key: "my-homes",  label: "My Homes",  icon: Building2,   to: "/care-home" },
  { key: "residents", label: "Residents", icon: Users,       to: "/residents" },
  { key: "tasks",     label: "Tasks",     icon: CheckSquare, to: "/tasks" },
  DRAWER_TAB,
];

// While her calendar is open (page_open.calendar, calendarOpenFor), Calendar takes the Residents slot; Residents stays in More.
// Every `to` must pass overseerCanOpen() like the set above ("/my-calendar" is on OVERSEER_ROUTE_ALLOW_LIST).
export const OVERSEER_TABS_WITH_CALENDAR = Object.freeze([
  OVERSEER_TABS[0],
  OVERSEER_TABS[1],
  { key: "calendar",  label: "Calendar",  icon: CalendarDays, to: CALENDAR_PATH },
  OVERSEER_TABS[3],
  DRAWER_TAB,
]);

// Exported for tests only (the tab arrays are pinned there). Not used anywhere else.
export const TAB_SETS = Object.freeze({
  caregiver: CAREGIVER_TABS,
  administrator: ADMINISTRATOR_TABS,
  placement: PLACEMENT_TABS,
  residentServices: RESIDENT_SERVICES_TABS,
  accounting: ACCOUNTING_TABS,
  executive: EXECUTIVE_TABS,
  overseer: OVERSEER_TABS,
});

export function tabsForRole(functionalRole) {
  switch (functionalRole) {
    case "caregiver":
      return CAREGIVER_TABS;
    case "placement_agent":
      return PLACEMENT_TABS;
    case "resident_services_coordinator":
      return RESIDENT_SERVICES_TABS;
    case "accounting_manager":
      return ACCOUNTING_TABS;
    case "app_manager":
    case "executive_director":
    case "office_manager":
    case "it_department":
      return EXECUTIVE_TABS;
    case "home_overseer":
      return OVERSEER_TABS;
    case "home_admin":
    case "home_director":
    case "compliance_manager":
    default:
      // Unknown / null functionalRole falls back to the Administrator tab set
      // so users always see something usable.
      return ADMINISTRATOR_TABS;
  }
}

// The tabs actually drawn: the role's set with every tab the person cannot
// open replaced from FALLBACK_TABS (or dropped when nothing fits). Caregiver
// and overseer sets are drawn as they are: their paths are checked by their
// own tests and route guards.
// `canOpen(path)` answers the router's question for this person.
export function visibleTabs(functionalRole, canOpen) {
  const base = tabsForRole(functionalRole);
  if (base === CAREGIVER_TABS || base === OVERSEER_TABS) return base;
  const pathOf = (t) => t.to.split("?")[0];
  const own = base.filter((t) => t !== DRAWER_TAB);
  const allowed = new Set(own.filter((t) => canOpen(pathOf(t))).map((t) => t.key));
  const chosen = [];
  for (const tab of own) {
    if (allowed.has(tab.key)) { chosen.push(tab); continue; }
    const spare = FALLBACK_TABS.find((t) =>
      !allowed.has(t.key) && !chosen.some((c) => c.key === t.key) && canOpen(pathOf(t)));
    if (spare) chosen.push(spare);
  }
  return [...chosen, DRAWER_TAB];
}

// Chat is an extra tab just before More for everyone who can open the Chat page (owner request 2027-01-01); no other tab is
// removed for it. Caregivers cannot open Chat, so their bar is unchanged.
export const CHAT_TAB = Object.freeze({ key: "chat", label: "Chat", icon: MessageSquare, to: "/team-chat" });
export function withChatTab(tabs, canOpen) {
  return canOpen(CHAT_TAB.to) ? [...tabs.filter((t) => t !== DRAWER_TAB), CHAT_TAB, DRAWER_TAB] : tabs;
}

// Matches a tab's `to` against the current location. Exact-match for "/" and
// "/?section=*" (so caregiver tabs only highlight when both pathname and
// section param match). Prefix-match for everything else so e.g. /residents/123
// keeps the Residents tab highlighted.
function isTabActive(tab, location) {
  if (tab.to === "__drawer__") return false;
  const [path, query = ""] = tab.to.split("?");
  if (query) {
    const tabSection = new URLSearchParams(query).get("section");
    const currentSection = new URLSearchParams(location.search).get("section") || "overview";
    return location.pathname === path && currentSection === tabSection;
  }
  if (path === "/") {
    return location.pathname === "/" && !location.search.includes("section=");
  }
  return location.pathname === path || location.pathname.startsWith(`${path}/`);
}

// Fixed bottom tab bar for the mobile shell.
// Height 64px + env(safe-area-inset-bottom). Layout pads main content to
// match so content never sits behind the bar.
export default function MobileBottomTabBar() {
  const location = useLocation();
  const { functionalRole, user, additionalRoles = [], tabAccess = [] } = useAuth();
  const { openDrawer } = useMobileDrawer();
  const { open: calendarOpen } = useCalendarOpen();
  const canOpen = (path) => canAccess(functionalRole, user?.role, path, additionalRoles, tabAccess);
  const tabs = withChatTab(functionalRole === "home_overseer" && calendarOpen
    ? OVERSEER_TABS_WITH_CALENDAR
    : visibleTabs(functionalRole, canOpen), canOpen);
  const labelSize = tabs.length > 5 ? "text-[10px] tracking-tight" : "text-[11px]";

  return (
    <nav
      data-print-hide=""
      aria-label="Primary"
      className="fixed bottom-0 inset-x-0 z-40 border-t border-border bg-card/95 backdrop-blur supports-[backdrop-filter]:bg-card/80"
      style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
    >
      <ul className="flex h-16 items-stretch px-1">
        {tabs.map(tab => {
          const Icon = tab.icon;
          const active = isTabActive(tab, location);
          const body = (
            <>
              <span
                className={`relative flex h-8 w-full max-w-14 items-center justify-center rounded-full transition-colors ${
                  active ? "bg-primary/10 text-primary" : "text-muted-foreground"
                }`}
              >
                <Icon className="w-5 h-5" strokeWidth={active ? 2.4 : 2} />
                {tab.key === "chat" && <ChatUnreadBadge className="absolute -top-1 left-1/2 ml-1.5 px-1.5 py-0 text-[10px] bg-red-600 text-white hover:bg-red-600" />}
              </span>
              <span className={`${labelSize} leading-none whitespace-nowrap ${active ? "text-primary font-semibold" : "text-muted-foreground"}`}>
                {tab.label}
              </span>
            </>
          );
          const cell = "w-full h-full flex flex-col items-center justify-center gap-1 active:opacity-70";

          if (tab.to === "__drawer__") {
            return (
              <li key={tab.key} className="flex-1 min-w-0">
                <button type="button" onClick={openDrawer} aria-label="More navigation" className={cell}>
                  {body}
                </button>
              </li>
            );
          }

          return (
            <li key={tab.key} className="flex-1 min-w-0">
              <Link to={tab.to} aria-current={active ? "page" : undefined} className={cell}>
                {body}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
