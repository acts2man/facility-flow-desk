import { Link, useLocation } from "react-router-dom";
import {
  Home as HomeIcon, Users, CheckSquare, CalendarDays, Bed,
  Bell, Kanban, ShieldCheck, Receipt, FileText, MoreHorizontal, Building2,
} from "lucide-react";
import { useAuth } from "@/lib/AuthContext";
import { useMobileDrawer } from "@/contexts/MobileDrawerContext";

// Approved role mapping (Phase 2):
//   caregiver                                            -> Caregiver tabs
//   home_admin                                           -> Administrator tabs
//   home_overseer (Administrator Overseer)               -> Overseer tabs
//   placement_agent, resident_services_coordinator       -> Placement tabs
//   accounting_manager, office_manager, home_director    -> Accounting tabs
//   app_manager, executive_director, compliance_manager,
//     it_department                                      -> Executive tabs
//   null / unrecognized                                  -> Administrator tabs (safe default)
//
// Each tab is { key, label, icon, to } where `to` is either a route path or
// the sentinel "__drawer__" which opens the MobileDrawer instead of navigating.
// `to` may include a query string (e.g. "/?section=todo") for caregiver
// sections.
const DRAWER_TAB = { key: "more", label: "More", icon: MoreHorizontal, to: "__drawer__" };

const CAREGIVER_TABS = [
  { key: "home",      label: "Home",      icon: HomeIcon,     to: "/?section=overview" },
  { key: "residents", label: "Residents", icon: Users,        to: "/?section=residents" },
  { key: "tasks",     label: "Tasks",     icon: CheckSquare,  to: "/?section=todo" },
  { key: "schedule",  label: "Schedule",  icon: CalendarDays, to: "/?section=schedule" },
  DRAWER_TAB,
];

const ADMINISTRATOR_TABS = [
  { key: "home",      label: "Home",      icon: HomeIcon, to: "/" },
  { key: "residents", label: "Residents", icon: Users,    to: "/residents" },
  { key: "occupancy", label: "Occupancy", icon: Bed,      to: "/occupancy" },
  { key: "alerts",    label: "Alerts",    icon: Bell,     to: "/alerts" },
  DRAWER_TAB,
];

const PLACEMENT_TABS = [
  { key: "home",      label: "Home",      icon: HomeIcon, to: "/" },
  { key: "leads",     label: "Leads",     icon: Kanban,   to: "/pipeline" },
  { key: "occupancy", label: "Occupancy", icon: Bed,      to: "/occupancy" },
  { key: "residents", label: "Residents", icon: Users,    to: "/residents" },
  DRAWER_TAB,
];

const ACCOUNTING_TABS = [
  { key: "home",       label: "Home",       icon: HomeIcon, to: "/" },
  { key: "approvals",  label: "Approvals",  icon: ShieldCheck, to: "/PendingApprovals" },
  { key: "receipts",   label: "Receipts",   icon: Receipt,  to: "/expense-coding" },
  { key: "statements", label: "Statements", icon: FileText, to: "/finance-dashboard" },
  DRAWER_TAB,
];

const EXECUTIVE_TABS = ADMINISTRATOR_TABS;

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

// Exported for tests only (the tab arrays are pinned there). Not used anywhere else.
export const TAB_SETS = Object.freeze({
  caregiver: CAREGIVER_TABS,
  administrator: ADMINISTRATOR_TABS,
  placement: PLACEMENT_TABS,
  accounting: ACCOUNTING_TABS,
  executive: EXECUTIVE_TABS,
  overseer: OVERSEER_TABS,
});

export function tabsForRole(functionalRole) {
  switch (functionalRole) {
    case "caregiver":
      return CAREGIVER_TABS;
    case "placement_agent":
    case "resident_services_coordinator":
      return PLACEMENT_TABS;
    case "accounting_manager":
    case "office_manager":
    case "home_director":
      return ACCOUNTING_TABS;
    case "app_manager":
    case "executive_director":
    case "compliance_manager":
    case "it_department":
      return EXECUTIVE_TABS;
    case "home_admin":
      return ADMINISTRATOR_TABS;
    case "home_overseer":
      return OVERSEER_TABS;
    default:
      // Per Phase 2 brief: unknown / null functionalRole falls back to the
      // Administrator tab set so users always see something usable.
      return ADMINISTRATOR_TABS;
  }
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
  const { functionalRole } = useAuth();
  const { openDrawer } = useMobileDrawer();
  const tabs = tabsForRole(functionalRole);

  return (
    <nav
      aria-label="Primary"
      className="fixed bottom-0 inset-x-0 z-40 bg-card border-t border-border"
      style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
    >
      <ul className="flex h-16 items-stretch">
        {tabs.map(tab => {
          const Icon = tab.icon;
          const active = isTabActive(tab, location);
          const labelClass = active
            ? "text-primary font-medium"
            : "text-muted-foreground";
          const iconClass = active ? "text-primary" : "text-muted-foreground";

          if (tab.to === "__drawer__") {
            return (
              <li key={tab.key} className="flex-1">
                <button
                  type="button"
                  onClick={openDrawer}
                  aria-label="More navigation"
                  className="w-full h-full flex flex-col items-center justify-center gap-0.5"
                >
                  <Icon className={`w-5 h-5 ${iconClass}`} />
                  <span className={`text-[11px] leading-none ${labelClass}`}>{tab.label}</span>
                </button>
              </li>
            );
          }

          return (
            <li key={tab.key} className="flex-1">
              <Link
                to={tab.to}
                aria-current={active ? "page" : undefined}
                className="w-full h-full flex flex-col items-center justify-center gap-0.5"
              >
                <Icon className={`w-5 h-5 ${iconClass}`} />
                <span className={`text-[11px] leading-none ${labelClass}`}>{tab.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
