import React, { useState, useEffect, useRef } from "react";
import { Outlet, Link, useLocation, useNavigate } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import { AssistantProvider } from "@/components/assistant/AssistantContext";
import DockedAssistant from "@/components/assistant/DockedAssistant";
import { SupportNotificationsProvider, SupportNavBadge } from "@/components/support/SupportNotificationsProvider";
import { SupportAdminNotificationsProvider, SupportAdminNavBadge } from "@/components/support/SupportAdminNotificationsProvider";
import NewTaskPopups from "@/components/tasks/NewTaskPopups";
import { NewEmailNotificationsProvider } from "@/components/communications/NewEmailNotificationsProvider";
import {
  Menu, ChevronRight, Shield, LogOut, GraduationCap, Home, Search, LinkIcon,
} from "lucide-react";

// Routes that get the collapsed icon-rail sidebar (workspace takeover mode).
// Communications was Phase 1 of the email workspace redesign; the SSC Care
// Scheduler (v7) reuses the exact same mechanism so it can run full-width.
// Both reclaim that 240px → 64px rail. Collapse/restore is derived from the
// pathname, so leaving /scheduling restores the sidebar automatically.
const WORKSPACE_TAKEOVER_PATHS = new Set(["/communications", "/scheduling"]);
const RAIL_COLLAPSED_WIDTH = "4rem"; // 64px
const RAIL_EXPANDED_WIDTH = "15rem"; // 240px
const RAIL_ACCENT = "#d4a23b";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import UserProfileModal from "@/components/UserProfileModal";
import AlertBadge from "@/components/AlertBadge";
import DeliveryQueueBadge from "@/components/DeliveryQueueBadge";
import TasksNavBadge from "@/components/TasksNavBadge";
import AttendanceAlertsBadge from "@/components/AttendanceAlertsBadge";
import AchSetupNavBadge from "@/components/AchSetupNavBadge";
import CommunicationsNavBadge from "@/components/communications/CommunicationsNavBadge";
import ChatUnreadBadge from "@/components/communications/ChatUnreadBadge";
import ViewAsPicker from "@/components/ViewAsPicker";
import ImpersonationRouteLogger from "@/components/ImpersonationRouteLogger";
import GlobalSearchBar from "@/components/search/GlobalSearchBar";
import ThemeToggle from "@/components/ThemeToggle";
import MobileTopBar from "@/components/mobile/MobileTopBar";
import PhoneTableStacker from "@/components/mobile/PhoneTableStacker";
import PhoneFitText from "@/components/mobile/PhoneFitText";
import MobileBottomTabBar from "@/components/mobile/MobileBottomTabBar";
import MobileDrawer from "@/components/mobile/MobileDrawer";
import MobilePWAInstallPrompt from "@/components/mobile/MobilePWAInstallPrompt";
import { useAuth } from "@/lib/AuthContext";
import { canAccess, displayRoleFor, WEEKLY_INSURANCE_CHECK_PATH, SECURITY_POLICIES_PATH } from "@/lib/permissions";
import { useSecurityPolicyAccess } from "@/hooks/useSecurityPolicyAccess";
import { useCalendarOpen } from "@/hooks/useCalendarOpen";
import { CALENDAR_PATH } from "@/lib/overseerCalendar";
import { SEARCHABLE_PAGES } from "@/lib/searchablePages";
import {
  CAREGIVER_NAV,
  CARE_HOME_ROLES,
  buildNavGroups,
  hideNavPath,
  isItemActive,
} from "@/lib/navConfig";
import { useWeeklyInsuranceCheckVisibility } from "@/hooks/useWeeklyInsuranceCheckVisibility";
import { useFacility } from "@/lib/FacilityContext";
import { insertMyHomesGroup, activeCareHomeFacilityId, shouldShowMyHomes, showPracticeHome, isPracticeHomeActive, PRACTICE_HOME_LABEL, PRACTICE_HOME_PATH, filterFacilitiesByName, MY_HOMES_SEARCH_THRESHOLD } from "@/lib/myHomesNav";
import { useOverseerAccess } from "@/hooks/useOverseerAccess";
import { useRecentlyVisited } from "@/hooks/useRecentlyVisited";
import { useIsMobile } from "@/hooks/use-mobile";
import { useQuery } from "@tanstack/react-query";
import SignedImage from "@/components/ui/SignedImage";

const LOGO_URL = "https://media.base44.com/images/public/69c4c32065e536b51efb03db/b29067361_b798d13af_a6397c46d_SSCLogo1-removebg-preview1.png";


// A top-level ROUTE link inside the caregiver sidebar (which is otherwise a list
// of ?section= buttons on the care-home dashboard). Used for the universal
// destinations every role gets — Team Hub and Links — so they are reachable from
// the caregiver seat, which never renders the standard operational nav.
function CaregiverRouteLink({ to, label, icon: Icon, onNavigate }) {
  const location = useLocation();
  const active = location.pathname.startsWith(to);
  return (
    <Link
      to={to}
      onClick={() => onNavigate()}
      style={{
        width: "100%",
        display: "flex",
        alignItems: "center",
        gap: "0.625rem",
        padding: "0.5rem 0.75rem",
        marginBottom: "0.25rem",
        borderRadius: "0.5rem",
        fontSize: "0.8125rem",
        fontWeight: active ? "600" : "400",
        color: active ? "#ffffff" : "rgba(255,255,255,0.85)",
        background: active ? "rgba(255,255,255,0.15)" : "transparent",
        borderLeft: active ? "3px solid #ffffff" : "3px solid transparent",
        textDecoration: "none",
        transition: "all 0.2s ease",
      }}
      onMouseEnter={e => { if (!active) e.currentTarget.style.background = "rgba(255,255,255,0.08)"; }}
      onMouseLeave={e => { if (!active) e.currentTarget.style.background = "transparent"; }}
    >
      <Icon style={{ width: "0.875rem", height: "0.875rem", flexShrink: 0, color: "rgba(255,255,255,0.9)" }} />
      <span>{label}</span>
    </Link>
  );
}


function CaregiverSidebarNav({ facilityName, onNavigate }) {
  const location = useLocation();
  const navigate = useNavigate();
  const currentSection = new URLSearchParams(location.search).get("section") || "overview";

  const handleClick = (id) => {
    navigate(`/?section=${id}`);
    onNavigate();
  };

  return (
    <>
      {/* Facility header */}
      <div style={{
        padding: "0.75rem 1rem",
        borderBottom: "1px solid rgba(255,255,255,0.1)",
        marginBottom: "0.25rem",
      }}>
        <p style={{ fontSize: "0.6rem", fontWeight: "700", letterSpacing: "0.08em", textTransform: "uppercase", color: "rgba(255,255,255,0.4)", marginBottom: "0.2rem" }}>
          My Care Home
        </p>
        <p style={{ fontSize: "0.8125rem", fontWeight: "600", color: "#ffffff", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {facilityName || "Care Home"}
        </p>
      </div>

      {/* Route links (not sections) that are available to EVERY role, Team Hub
          and Links included. They sit above the section list because they leave
          the care-home dashboard entirely. */}
      <CaregiverRouteLink to="/team-hub" label="Team Hub" icon={GraduationCap} onNavigate={onNavigate} />
      <CaregiverRouteLink to="/links" label="Links" icon={LinkIcon} onNavigate={onNavigate} />

      {/* Nav items */}
      {CAREGIVER_NAV.map(item => {
        const Icon = item.icon;
        const active = currentSection === item.id;
        return (
          <button
            key={item.id}
            onClick={() => handleClick(item.id)}
            style={{
              width: "100%",
              display: "flex",
              alignItems: "center",
              gap: "0.625rem",
              padding: "0.5rem 0.75rem",
              borderRadius: "0.5rem",
              fontSize: "0.8125rem",
              fontWeight: active ? "600" : "400",
              color: active ? "#ffffff" : "rgba(255,255,255,0.85)",
              background: active ? "rgba(255,255,255,0.15)" : "transparent",
              borderLeft: active ? "3px solid #ffffff" : "3px solid transparent",
              border: "none",
              cursor: "pointer",
              transition: "all 0.2s ease",
              textAlign: "left",
            }}
            onMouseEnter={e => { if (!active) { e.currentTarget.style.background = "rgba(255,255,255,0.08)"; } }}
            onMouseLeave={e => { if (!active) { e.currentTarget.style.background = "transparent"; } }}
          >
            <Icon style={{ width: "0.875rem", height: "0.875rem", flexShrink: 0, color: "rgba(255,255,255,0.9)" }} />
            <span>{item.label}</span>
          </button>
        );
      })}
    </>
  );
}


function NavItem({ item, onNavigate, iconOnly = false }) {
  const location = useLocation();
  const Icon = item.icon;
  const active = isItemActive(item, location);

  const handleClick = (e) => {
    // Only close sidebar on mobile; don't close dropdown for Communications sub-items
    const isCommunicationsSubItem = ["/communications", "/team-chat", "/call-recordings", "/ivr-system"].includes(item.path);
    if (!isCommunicationsSubItem) {
      onNavigate();
    }
  };

  if (iconOnly) {
    return (
      <Link
        to={item.path}
        onClick={handleClick}
        title={item.label}
        style={{
          position: "relative",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          width: "2.5rem", height: "2.5rem",
          margin: "0.125rem auto",
          borderRadius: "0.5rem",
          color: active ? "#ffffff" : "rgba(255,255,255,0.75)",
          background: active ? "rgba(212,162,59,0.16)" : "transparent",
          borderLeft: active ? `3px solid ${RAIL_ACCENT}` : "3px solid transparent",
          paddingLeft: active ? 0 : "3px",
          transition: "all 0.15s ease",
          textDecoration: "none",
        }}
        onMouseEnter={e => { if (!active) e.currentTarget.style.background = "rgba(255,255,255,0.08)"; }}
        onMouseLeave={e => { if (!active) e.currentTarget.style.background = "transparent"; }}
      >
        <Icon style={{ width: "1rem", height: "1rem", color: active ? RAIL_ACCENT : "rgba(255,255,255,0.85)" }} />
        {item.badge && (
          <span style={{ position: "absolute", top: 3, right: 3 }}>
            <AlertBadge category={item.badge === "all" ? null : item.badge} />
          </span>
        )}
        {item.supportBadge && (
          <span style={{ position: "absolute", top: 3, right: 3 }}>
            <SupportNavBadge />
            <SupportAdminNavBadge />
          </span>
        )}
        {item.tasksBadge && (
          <span style={{ position: "absolute", top: 3, right: 3 }}>
            <TasksNavBadge />
          </span>
        )}
        {item.attendanceBadge && (
          <span style={{ position: "absolute", top: 3, right: 3 }}>
            <AttendanceAlertsBadge />
          </span>
        )}
        {item.achSetupBadge && (
          <span style={{ position: "absolute", top: 3, right: 3 }}>
            <AchSetupNavBadge />
          </span>
        )}
        {item.emailsBadge && (
          <span style={{ position: "absolute", top: 3, right: 3 }}>
            <CommunicationsNavBadge />
          </span>
        )}
        {item.chatBadge && (
          <span style={{ position: "absolute", top: 3, right: 3 }}>
            <ChatUnreadBadge />
          </span>
        )}
      </Link>
    );
  }

  return (
    <Link
      to={item.path}
      onClick={handleClick}
      style={{
        display: "flex",
        alignItems: "center",
        gap: "0.625rem",
        padding: "0.5rem 0.75rem",
        borderRadius: "0.5rem",
        fontSize: "0.8125rem",
        fontWeight: active ? "600" : "400",
        color: active ? "#ffffff" : "rgba(255,255,255,0.85)",
        background: active ? "rgba(255,255,255,0.15)" : "transparent",
        borderLeft: active ? "3px solid #ffffff" : "3px solid transparent",
        transition: "all 0.2s ease",
        textDecoration: "none",
      }}
      onMouseEnter={e => { if (!active) { e.currentTarget.style.background = "rgba(255,255,255,0.08)"; e.currentTarget.style.transform = "translateX(2px)"; } }}
      onMouseLeave={e => { if (!active) { e.currentTarget.style.background = "transparent"; e.currentTarget.style.transform = ""; } }}
    >
      <Icon style={{ width: "0.875rem", height: "0.875rem", flexShrink: 0, color: "rgba(255,255,255,0.9)" }} />
      <span style={{ flex: 1 }}>{item.label}</span>
      {item.badge && <AlertBadge category={item.badge === "all" ? null : item.badge} />}
      {item.supportBadge && <SupportNavBadge />}
      {item.supportBadge && <SupportAdminNavBadge />}
      {item.deliveryBadge && <DeliveryQueueBadge deliveryStatus={item.deliveryBadge} />}
      {item.tasksBadge && <TasksNavBadge />}
      {item.attendanceBadge && <AttendanceAlertsBadge />}
      {item.achSetupBadge && <AchSetupNavBadge />}
      {item.emailsBadge && <><CommunicationsNavBadge /><ChatUnreadBadge /></>}
      {item.chatBadge && <ChatUnreadBadge />}
    </Link>
  );
}

/**
 * In workspace-takeover (icon-rail) mode, group headers are dropped — we
 * flatten every nav item into a single column of icon buttons so the rail
 * stays at 64px. Group labels reappear when the rail is hover-expanded
 * (overlay rendered separately in the main Layout body).
 */
function IconRailNav({ groups }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", padding: "0.25rem 0" }}>
      {groups.map((group, gi) => (
        <React.Fragment key={gi}>
          {group.items.map(item => (
            <NavItem key={item.label} item={item} onNavigate={() => {}} iconOnly />
          ))}
          {gi < groups.length - 1 && (
            <div style={{ height: "1px", background: "rgba(255,255,255,0.06)", margin: "0.3rem 0.75rem" }} />
          )}
        </React.Fragment>
      ))}
    </div>
  );
}

function NavGroup({ group, location, onNavigate, openDropdowns, toggleDropdown }) {
  const hasActive = group.items.some(item => isItemActive(item, location));

  if (!group.label) {
    return (
      <div>
        {group.items.map((item, idx) => (
          <React.Fragment key={item.label}>
            <NavItem item={item} onNavigate={onNavigate} />
            {idx < group.items.length - 1 && (
              <div style={{ height: "1px", background: "rgba(255,255,255,0.07)", margin: "0.15rem 0.75rem" }} />
            )}
          </React.Fragment>
        ))}
      </div>
    );
  }

  const isOpen = openDropdowns[group.label] !== undefined ? openDropdowns[group.label] : hasActive;

  return (
    <Collapsible open={isOpen} onOpenChange={() => toggleDropdown(group.label)}>
      <CollapsibleTrigger asChild>
        <button
          style={{
            width: "100%",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "0.5rem 0.75rem",
            borderRadius: "0.5rem",
            fontSize: "0.6875rem",
            fontWeight: "700",
            letterSpacing: "0.07em",
            textTransform: "uppercase",
            color: "rgba(255,255,255,0.5)",
            background: "transparent",
            border: "none",
            cursor: "pointer",
            transition: "all 0.2s ease",
          }}
          onMouseEnter={e => { e.currentTarget.style.color = "rgba(255,255,255,0.85)"; }}
          onMouseLeave={e => { e.currentTarget.style.color = "rgba(255,255,255,0.5)"; }}
        >
          <span>{group.label}</span>
          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
            {group.label === "Alerts" && <AlertBadge category={null} showZero={false} />}
            {group.label === "Communications" && <><CommunicationsNavBadge /><ChatUnreadBadge /></>}
            <ChevronRight style={{
              width: "0.75rem",
              height: "0.75rem",
              color: "rgba(255,255,255,0.4)",
              transition: "transform 0.2s ease",
              transform: isOpen ? "rotate(90deg)" : "rotate(0deg)",
            }} />
          </div>
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div style={{
          marginLeft: "0.75rem",
          borderLeft: "2px solid rgba(255,255,255,0.1)",
          paddingLeft: "0.5rem",
          paddingTop: "0.125rem",
          paddingBottom: "0.25rem",
          marginBottom: "0.25rem",
        }}>
          {group.items.map((item, idx) => (
            <React.Fragment key={item.label}>
              <NavItem item={item} onNavigate={onNavigate} />
              {idx < group.items.length - 1 && (
                <div style={{ height: "1px", background: "rgba(255,255,255,0.07)", margin: "0.15rem 0.5rem" }} />
              )}
            </React.Fragment>
          ))}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

// Desktop "My Homes" sidebar group. Data-driven (from FacilityContext), styled
// to match NavGroup's dark collapsible. Clicking a home sets it active and
// navigates to its full workspace at /care-home?facility_id=<id>.
// Exported for render-regression tests (see myHomesSidebar.test.jsx). This is
// the desktop "My Homes" group whose render path reads MY_HOMES_SEARCH_THRESHOLD
// + filterFacilitiesByName — the identifiers that shipped unimported and crashed
// home_director login.
export function MyHomesNavGroup({ myFacilities, activeFacilityId, urlFacilityId, onSelect, onNavigate, practice = false, practiceActive = false, onSelectPractice }) {
  const [open, setOpen] = useState(true);
  const [query, setQuery] = useState("");
  const showSearch = myFacilities.length > MY_HOMES_SEARCH_THRESHOLD;
  const visible = filterFacilitiesByName(myFacilities, query);

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger asChild>
        <button
          style={{
            width: "100%", display: "flex", alignItems: "center", justifyContent: "space-between",
            padding: "0.5rem 0.75rem", borderRadius: "0.5rem", fontSize: "0.6875rem", fontWeight: "700",
            letterSpacing: "0.07em", textTransform: "uppercase", color: "rgba(255,255,255,0.5)",
            background: "transparent", border: "none", cursor: "pointer", transition: "all 0.2s ease",
          }}
          onMouseEnter={e => { e.currentTarget.style.color = "rgba(255,255,255,0.85)"; }}
          onMouseLeave={e => { e.currentTarget.style.color = "rgba(255,255,255,0.5)"; }}
        >
          <span style={{ display: "flex", alignItems: "center", gap: "0.4rem" }}>
            <Home style={{ width: "0.8rem", height: "0.8rem" }} />
            My Homes
            <span style={{ opacity: 0.6, fontWeight: 600 }}>({myFacilities.length + (practice ? 1 : 0)})</span>
          </span>
          <ChevronRight style={{
            width: "0.75rem", height: "0.75rem", color: "rgba(255,255,255,0.4)",
            transition: "transform 0.2s ease", transform: open ? "rotate(90deg)" : "rotate(0deg)",
          }} />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div style={{
          marginLeft: "0.75rem", borderLeft: "2px solid rgba(255,255,255,0.1)", paddingLeft: "0.5rem",
          paddingTop: "0.125rem", paddingBottom: "0.25rem", marginBottom: "0.25rem",
        }}>
          {showSearch && (
            <div style={{ display: "flex", alignItems: "center", gap: "0.4rem", padding: "0.25rem 0.4rem", marginBottom: "0.25rem" }}>
              <Search style={{ width: "0.8rem", height: "0.8rem", color: "rgba(255,255,255,0.4)", flexShrink: 0 }} />
              <input
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder="Filter homes…"
                style={{
                  flex: 1, minWidth: 0, background: "rgba(255,255,255,0.06)", border: "1px solid rgba(255,255,255,0.1)",
                  borderRadius: "0.35rem", padding: "0.25rem 0.5rem", fontSize: "0.75rem", color: "rgba(255,255,255,0.9)",
                  outline: "none",
                }}
              />
            </div>
          )}
          {practice && (
            <button
              onClick={() => { onSelectPractice?.(); onNavigate?.(); }}
              aria-current={practiceActive ? "true" : undefined}
              style={{
                width: "100%", display: "flex", alignItems: "center", gap: "0.5rem", textAlign: "left",
                padding: "0.4rem 0.5rem", borderRadius: "0.4rem", fontSize: "0.8rem", border: "none", cursor: "pointer",
                background: practiceActive ? "rgba(212,162,59,0.18)" : "transparent",
                color: practiceActive ? "#f0d9a8" : "rgba(255,255,255,0.8)",
                fontWeight: practiceActive ? 600 : 400,
              }}
            >
              <Building2Dot active={practiceActive} />
              <span style={{ flex: 1 }}>{PRACTICE_HOME_LABEL}</span>
            </button>
          )}
          {visible.length === 0 && !(practice && myFacilities.length === 0) ? (
            <p style={{ fontSize: "0.72rem", color: "rgba(255,255,255,0.4)", padding: "0.4rem 0.5rem", fontStyle: "italic" }}>
              No homes match.
            </p>
          ) : (
            visible.map(f => {
              const isActive = f.id === activeFacilityId || f.id === urlFacilityId;
              return (
                <button
                  key={f.id}
                  onClick={() => { onSelect(f.id); onNavigate?.(); }}
                  aria-current={isActive ? "true" : undefined}
                  style={{
                    width: "100%", display: "flex", alignItems: "center", gap: "0.5rem", textAlign: "left",
                    padding: "0.4rem 0.5rem", borderRadius: "0.4rem", fontSize: "0.8rem", border: "none", cursor: "pointer",
                    background: isActive ? "rgba(212,162,59,0.18)" : "transparent",
                    color: isActive ? "#f0d9a8" : "rgba(255,255,255,0.8)",
                    fontWeight: isActive ? 600 : 400, transition: "background 0.15s ease",
                  }}
                  onMouseEnter={e => { if (!isActive) e.currentTarget.style.background = "rgba(255,255,255,0.06)"; }}
                  onMouseLeave={e => { if (!isActive) e.currentTarget.style.background = "transparent"; }}
                >
                  <Building2Dot active={isActive} />
                  <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{f.name}</span>
                </button>
              );
            })
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

// Tiny leading dot for a My Homes row (active = accent, else muted).
function Building2Dot({ active }) {
  return (
    <span style={{
      width: "0.4rem", height: "0.4rem", borderRadius: "9999px", flexShrink: 0,
      background: active ? "#d4a23b" : "rgba(255,255,255,0.35)",
    }} />
  );
}

function LayoutShell() {
  const location = useLocation();
  const navigate = useNavigate();
  const { myFacilities, activeFacilityId, setActiveFacility } = useFacility();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [user, setUser] = useState(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const [openDropdowns, setOpenDropdowns] = useState({});
  const closeMobile = () => setMobileOpen(false);
  const isMobile = useIsMobile();
  const { functionalRole, additionalRoles = [], user: authUser, allowedFacilityIds, actualUser, isImpersonating, tabAccess = [], isAuthReady } = useAuth();
  // An Administrator Overseer has chat but no email inboxes: an old /communications link, a chat alert or a phone push that points
  // there opens her chat-only page instead (same ?thread=). Nothing else on /communications opens for her.
  useEffect(() => {
    if (functionalRole !== "home_overseer" || location.pathname.replace(/\/+$/, "") !== "/communications") return;
    const thread = new URLSearchParams(location.search).get("thread");
    navigate(thread ? `/team-chat?thread=${encodeURIComponent(thread)}` : "/team-chat", { replace: true });
  }, [functionalRole, location.pathname, location.search, navigate]);
  const { visible: weeklyInsuranceVisible } = useWeeklyInsuranceCheckVisibility();
  // Security > Policies: shown only to a login the database says can see at least one document.
  const { showMenu: securityPoliciesVisible } = useSecurityPolicyAccess();
  const { open: calendarOpen } = useCalendarOpen();
  const isCaregiver = CARE_HOME_ROLES.has(functionalRole);
  const { recordVisit } = useRecentlyVisited();

  // For caregiver: resolve their facility name for the sidebar header. Gate
  // on isAuthReady so the query doesn't fire with allowedFacilityIds=null
  // mid-bootstrap and select a wrong/empty facility.
  const { data: allFacilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
    enabled: isAuthReady && isCaregiver,
  });
  const caregiverFacility = isCaregiver
    ? (allowedFacilityIds?.length > 0
        ? allFacilities.find(f => allowedFacilityIds.includes(f.id))
        : allFacilities[0]) || null
    : null;

  const toggleDropdown = (title) => {
    setOpenDropdowns(prev => ({ ...prev, [title]: !prev[title] }));
  };

  // Auto-open ONLY the dropdown that contains the active page; all others stay closed
  useEffect(() => {
    const groups = buildNavGroups(functionalRole, authUser?.role, additionalRoles, tabAccess);
    const updates = {};
    groups.forEach(group => {
      if (group.label) {
        const hasActive = group.items.some(item => isItemActive(item, location));
        if (hasActive) updates[group.label] = true;
      }
    });
    setOpenDropdowns(updates);
  }, [location.pathname, functionalRole, authUser?.role, tabAccess]);

  // Record route visits for the "Recently Visited" empty state in global search.
  // Match on pathname + search so e.g. /alerts?category=billing is recorded as
  // "Billing Alerts" rather than "All Alerts". Skip dynamic detail routes for
  // now — resolving e.g. a resident's display name requires async lookup.
  useEffect(() => {
    const pathWithSearch = `${location.pathname}${location.search || ""}`;
    const match =
      SEARCHABLE_PAGES.find(p => p.path === pathWithSearch) ||
      SEARCHABLE_PAGES.find(p => p.path === location.pathname);
    if (match) {
      recordVisit({ path: match.path, label: match.label, section: match.section });
    }
  }, [location.pathname, location.search, recordVisit]);

  // Mirror the effective user from AuthContext so the sidebar/header reflect
  // the impersonated identity when active. Falls back to a one-shot fetch if
  // the context hasn't populated yet.
  useEffect(() => {
    if (authUser) {
      setUser(authUser);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const currentUser = await base44.auth.me();
        try {
          const entityData = await base44.entities.User.list({ id: currentUser.id });
          if (entityData && entityData.length > 0) {
            const e = entityData[0];
            currentUser.profile_picture_url = e.profile_picture_url || null;
            currentUser.first_name = e.first_name || currentUser.first_name;
            currentUser.last_name = e.last_name || currentUser.last_name;
          }
        } catch { /* noop */ }
        if (!cancelled) setUser(currentUser);
      } catch (error) {
        console.error("Error loading user:", error);
      }
    })();
    return () => { cancelled = true; };
  }, [authUser]);

  const handleLogout = async () => {
    try {
      await base44.auth.logout();
    } catch (error) {
      console.error("Error logging out:", error);
    }
  };

  // Debug: log tab access for verification
  if (tabAccess?.length > 0) {
    console.log('Tab access granted:', tabAccess);
  }
  // Weekly Insurance Check launch switch (UI only; the database enforces roles).
  const baseNavGroupsRaw = weeklyInsuranceVisible
    ? buildNavGroups(functionalRole, authUser?.role, additionalRoles, tabAccess)
    : hideNavPath(buildNavGroups(functionalRole, authUser?.role, additionalRoles, tabAccess), WEEKLY_INSURANCE_CHECK_PATH);
  const baseNavGroupsSec = securityPoliciesVisible ? baseNavGroupsRaw : hideNavPath(baseNavGroupsRaw, SECURITY_POLICIES_PATH);
  // Overseer calendar: an overseer sees the item only while her page switch is open (Leadership always, by role).
  const baseNavGroups = calendarOpen ? baseNavGroupsSec : hideNavPath(baseNavGroupsSec, CALENDAR_PATH);

  // Inject the data-driven "My Homes" group directly under Facilities. Gated to
  // home_admin / home_director (MY_HOMES_ROLES) so unrestricted back-office roles
  // don't get an all-homes group; inside that gate it is driven purely by
  // user_facility_access scope (myFacilities) — NOT by tab_access /
  // ROLE_NAV_ACCESS — so a newly provisioned home_admin sees their homes at once.
  // The Administrator Overseer's request for access runs only for that role (no extra request for any other seat).
  const { access: overseerAccess } = useOverseerAccess({ enabled: functionalRole === "home_overseer" });
  const practiceHome = showPracticeHome(functionalRole, overseerAccess);
  const showMyHomes = shouldShowMyHomes(functionalRole, myFacilities.length, practiceHome);
  const urlFacilityId = activeCareHomeFacilityId(location);
  const navGroups = showMyHomes
    ? insertMyHomesGroup(baseNavGroups, { label: "My Homes", __myHomes: true, items: [] })
    : baseNavGroups;

  // Workspace-takeover detection. When on /communications (or any future
  // workspace route), collapse the global sidebar to an icon-only rail so
  // the page can run a Gmail/Outlook-style multi-column layout without
  // fighting the global nav for horizontal real estate. Caregivers keep
  // their custom sidebar (the takeover is for the standard nav only).
  // Resident Snapshot lives at /vacancy-tracker?tab=snapshot (a sub-tab, same
  // pathname as the other Vacancy Tracker tabs), so it can't join
  // WORKSPACE_TAKEOVER_PATHS by pathname alone — that would collapse the rail
  // for Business/Bed Lease/Leads too. Gate it on the tab query param so only the
  // Snapshot tab takes over; switching tabs restores the sidebar automatically.
  const isSnapshotTab =
    location.pathname === "/vacancy-tracker" &&
    new URLSearchParams(location.search).get("tab") === "snapshot";
  const isWorkspaceTakeover =
    !isCaregiver && (WORKSPACE_TAKEOVER_PATHS.has(location.pathname) || isSnapshotTab);
  const [railHoverExpanded, setRailHoverExpanded] = useState(false);
  const hoverTimerRef = useRef(null);
  // Reset hover state any time we leave a workspace route, so the overlay
  // can't get stuck open after navigation.
  useEffect(() => {
    if (!isWorkspaceTakeover) setRailHoverExpanded(false);
  }, [isWorkspaceTakeover]);

  // Mobile shell (< 768px / below Tailwind `md`).
  // Top bar: MobileTopBar (56px + safe-area-inset-top, sticky).
  // Bottom bar: MobileBottomTabBar (64px + safe-area-inset-bottom, fixed).
  // Drawer: MobileDrawer (left, controlled by MobileDrawerContext).
  // Layout.jsx mounts these and leaves all internal logic to the components.
  //
  // IMPORTANT — cutoff is `md` (768px), not `lg` (1024px). Reverting this
  // breaks the mobile/desktop split agreed in the mobile build brief. See
  // MOBILE_CHANGELOG.md (Phase 1). The previous `lg:` cutoff left the
  // 768–1023 range stuck behind the hamburger; that range is now treated
  // as desktop until a dedicated tablet layout exists.
  if (isMobile) {
    const accessGranted = canAccess(functionalRole, authUser?.role, location.pathname, additionalRoles, tabAccess);
    return (
      <>
        {/* 100dvh, not 100vh: on iOS / Android 100vh includes the area behind
            the browser's address bar, which pushed the tab bar off-screen. */}
        <div className="flex flex-col h-[100dvh] overflow-hidden bg-background">
          <MobileTopBar />

          <main
            className="flex-1 overflow-y-auto mobile-scroll p-4"
            style={{ paddingBottom: "calc(64px + 24px + env(safe-area-inset-bottom))" }}
          >
            {user && !accessGranted ? (
              <div className="flex flex-col items-center justify-center h-full gap-4 text-center">
                <Shield className="w-16 h-16 text-muted-foreground" />
                <h2 className="text-xl font-semibold text-foreground">Access Denied</h2>
                <p className="text-sm text-muted-foreground max-w-sm">
                  Your role <strong>({displayRoleFor(functionalRole, user?.display_role_label) || "unassigned"})</strong> does not have permission to view this page.
                  Contact your App Manager to request access.
                </p>
              </div>
            ) : (
              <Outlet />
            )}
          </main>

          <MobileBottomTabBar />
        </div>

        <MobileDrawer />
        <MobilePWAInstallPrompt />
        <PhoneTableStacker />
        <PhoneFitText />

        <UserProfileModal
          open={profileOpen}
          onOpenChange={setProfileOpen}
          user={user}
          onProfileUpdate={setUser}
        />
        <ImpersonationRouteLogger />
      </>
    );
  }

  // Desktop shell (>= 768px / Tailwind `md` and up).
  // The `md:` responsive utilities below (md:hidden, md:translate-x-0,
  // md:ml-[15rem]) replaced the previous `lg:` variants on 2026-05-11 as
  // part of the mobile cutoff move — see comment above and MOBILE_CHANGELOG.md.
  return (
    <>
      <style>{`
        .sidebar-scroll::-webkit-scrollbar { width: 5px; }
        .sidebar-scroll::-webkit-scrollbar-track { background: rgba(0,0,0,0.1); }
        .sidebar-scroll::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.2); border-radius: 3px; }
        .sidebar-scroll::-webkit-scrollbar-thumb:hover { background: rgba(255,255,255,0.35); }
      `}</style>

      <div className="flex h-screen overflow-hidden bg-background">
        {mobileOpen && (
          <div className="fixed inset-0 bg-black/40 z-40 md:hidden" onClick={closeMobile} />
        )}

        {/* Sidebar — in workspace-takeover mode the rail width drops to 4rem
            and only re-expands as a fixed overlay on hover (does NOT push the
            main content, since the main area's left margin is keyed off
            isWorkspaceTakeover, not the hover state). */}
        <aside
          data-print-hide=""
          onMouseEnter={() => {
            if (!isWorkspaceTakeover) return;
            if (hoverTimerRef.current) { clearTimeout(hoverTimerRef.current); hoverTimerRef.current = null; }
            setRailHoverExpanded(true);
          }}
          onMouseLeave={() => {
            if (!isWorkspaceTakeover) return;
            // small grace period so brushing past doesn't snap shut
            hoverTimerRef.current = setTimeout(() => setRailHoverExpanded(false), 150);
          }}
          style={{
            width: (isWorkspaceTakeover && !railHoverExpanded) ? RAIL_COLLAPSED_WIDTH : RAIL_EXPANDED_WIDTH,
            minWidth: (isWorkspaceTakeover && !railHoverExpanded) ? RAIL_COLLAPSED_WIDTH : RAIL_EXPANDED_WIDTH,
            flexShrink: 0,
            background: "linear-gradient(180deg, #0a0a0a 0%, #1a1a1a 100%)",
            borderRight: "1px solid rgba(255,255,255,0.08)",
            display: "flex",
            flexDirection: "column",
            position: "fixed",
            top: 0,
            bottom: 0,
            left: 0,
            // Hover-expanded overlay sits above the workspace content.
            zIndex: railHoverExpanded ? 60 : 50,
            transition: "transform 0.2s ease, width 0.15s ease, min-width 0.15s ease",
            boxShadow: railHoverExpanded ? "4px 0 24px rgba(0,0,0,0.4)" : "none",
          }}
          className={`${!mobileOpen ? "-translate-x-full md:translate-x-0" : "translate-x-0"}`}
        >
          {/* Logo Header */}
          {isCaregiver ? (
            <div style={{
              borderBottom: "1px solid rgba(255,255,255,0.1)",
              flexShrink: 0,
              overflow: "hidden",
              height: "9rem",
            }}>
              <img
                src="https://media.base44.com/images/public/69c4c32065e536b51efb03db/1063eebaf_2021-06-10.jpg"
                alt="Care Home"
                style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition: "center", display: "block" }}
              />
            </div>
          ) : (
            <div style={{
              background: "rgba(0,0,0,0.5)",
              borderBottom: "1px solid rgba(255,255,255,0.1)",
              padding: (isWorkspaceTakeover && !railHoverExpanded) ? "0.75rem 0.5rem" : "1.25rem 1.25rem 1rem",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              flexShrink: 0,
              overflow: "hidden",
            }}>
              <img
                src={LOGO_URL}
                alt="Sacramento Senior Care"
                style={{
                  width: "100%",
                  maxWidth: (isWorkspaceTakeover && !railHoverExpanded) ? "2rem" : "10rem",
                  objectFit: "contain",
                  transition: "max-width 0.15s ease",
                }}
              />
            </div>
          )}

          {/* Nav */}
          <nav
            className="sidebar-scroll"
            style={{
              flex: 1,
              overflowY: "auto",
              padding: "0.5rem 0.25rem",
            }}
          >
            {isCaregiver ? (
              <CaregiverSidebarNav
                facilityName={caregiverFacility?.name}
                onNavigate={closeMobile}
              />
            ) : (isWorkspaceTakeover && !railHoverExpanded) ? (
              <IconRailNav groups={navGroups} />
            ) : (
              navGroups.map((group, i) => (
                <React.Fragment key={group.__myHomes ? "my-homes" : i}>
                  {group.__myHomes ? (
                    <MyHomesNavGroup
                      myFacilities={myFacilities}
                      activeFacilityId={activeFacilityId}
                      urlFacilityId={urlFacilityId}
                      onSelect={(id) => { setActiveFacility(id); navigate(`/care-home?facility_id=${id}`); }}
                      onNavigate={closeMobile}
                      practice={practiceHome}
                      practiceActive={isPracticeHomeActive(location)}
                      onSelectPractice={() => navigate(PRACTICE_HOME_PATH)}
                    />
                  ) : (
                    <NavGroup
                      group={group}
                      location={location}
                      onNavigate={closeMobile}
                      openDropdowns={openDropdowns}
                      toggleDropdown={toggleDropdown}
                    />
                  )}
                  {i < navGroups.length - 1 && (
                    <div style={{ height: "1px", background: "rgba(255,255,255,0.06)", margin: "0.25rem 0.75rem" }} />
                  )}
                </React.Fragment>
              ))
            )}
          </nav>

          {/* Footer */}
          <div style={{
            background: "rgba(0,0,0,0.4)",
            borderTop: "1px solid rgba(255,255,255,0.1)",
            padding: (isWorkspaceTakeover && !railHoverExpanded) ? "0.5rem 0.25rem" : "0.875rem 1rem",
            flexShrink: 0,
          }}>
            {(isWorkspaceTakeover && !railHoverExpanded) ? (
              <div style={{
                display: "flex", flexDirection: "column", alignItems: "center", gap: "0.4rem",
              }}>
                {user && (
                  <button
                    onClick={() => setProfileOpen(true)}
                    title={(user.first_name && user.last_name) ? `${user.first_name} ${user.last_name}` : user.email}
                    style={{
                      width: "2rem", height: "2rem", borderRadius: "9999px",
                      border: "1px solid rgba(255,255,255,0.15)",
                      background: "rgba(255,255,255,0.08)",
                      color: "#fff", fontSize: "0.6875rem", fontWeight: "700",
                      display: "flex", alignItems: "center", justifyContent: "center",
                      cursor: "pointer", padding: 0,
                    }}
                  >
                    {user.profile_picture_url
                      ? <SignedImage src={user.profile_picture_url} alt="" style={{ width: "100%", height: "100%", objectFit: "cover", borderRadius: "9999px" }} />
                      : ((user.first_name?.[0] || user.email?.[0] || "?").toUpperCase())}
                  </button>
                )}
                <button
                  onClick={handleLogout}
                  title="Logout"
                  style={{
                    width: "2rem", height: "2rem", borderRadius: "0.375rem",
                    border: "1px solid rgba(255,255,255,0.1)",
                    background: "rgba(255,255,255,0.06)",
                    color: "rgba(255,255,255,0.75)",
                    display: "flex", alignItems: "center", justifyContent: "center",
                    cursor: "pointer", padding: 0,
                  }}
                >
                  <LogOut style={{ width: "0.875rem", height: "0.875rem" }} />
                </button>
              </div>
            ) : (<>
            {user && (
              <div style={{ marginBottom: "0.75rem" }}>
                <p style={{ fontSize: "0.6875rem", color: "rgba(255,255,255,0.4)", marginBottom: "0.25rem" }}>
                  {isImpersonating ? "Viewing as" : "Logged in as"}
                </p>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.5rem" }}>
                  <p style={{ fontSize: "0.8125rem", fontWeight: "500", color: "#ffffff", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {user.first_name && user.last_name ? `${user.first_name} ${user.last_name}` : user.first_name || user.last_name || "No Name Set"}
                  </p>
                  <div style={{ display: "flex", alignItems: "center", gap: "0.25rem", flexShrink: 0 }}>
                    <ViewAsPicker />
                    <button
                      onClick={() => setProfileOpen(true)}
                      style={{
                        fontSize: "0.6875rem",
                        color: "rgba(255,255,255,0.5)",
                        background: "rgba(255,255,255,0.08)",
                        border: "none",
                        borderRadius: "0.25rem",
                        padding: "0.2rem 0.5rem",
                        cursor: "pointer",
                        flexShrink: 0,
                        transition: "all 0.15s ease",
                      }}
                      onMouseEnter={e => e.currentTarget.style.background = "rgba(255,255,255,0.15)"}
                      onMouseLeave={e => e.currentTarget.style.background = "rgba(255,255,255,0.08)"}
                    >
                      Profile
                    </button>
                  </div>
                </div>
                {isImpersonating && actualUser ? (
                  <p style={{ fontSize: "0.6875rem", color: "rgba(255,255,255,0.5)", marginTop: "0.2rem" }}>
                    viewing as · {actualUser.first_name && actualUser.last_name
                      ? `${actualUser.first_name} ${actualUser.last_name}`
                      : actualUser.first_name || actualUser.last_name || actualUser.email || "you"}
                  </p>
                ) : functionalRole && (
                  <p style={{ fontSize: "0.6875rem", color: "rgba(255,255,255,0.35)", marginTop: "0.2rem" }}>
                    {displayRoleFor(functionalRole, user?.display_role_label)}
                  </p>
                )}
              </div>
            )}
            <button
              onClick={handleLogout}
              style={{
                width: "100%",
                display: "flex",
                alignItems: "center",
                gap: "0.5rem",
                padding: "0.5rem 0.75rem",
                borderRadius: "0.375rem",
                fontSize: "0.8125rem",
                color: "rgba(255,255,255,0.7)",
                background: "rgba(255,255,255,0.06)",
                border: "1px solid rgba(255,255,255,0.1)",
                cursor: "pointer",
                transition: "all 0.15s ease",
              }}
              onMouseEnter={e => { e.currentTarget.style.background = "rgba(255,255,255,0.12)"; e.currentTarget.style.color = "#ffffff"; }}
              onMouseLeave={e => { e.currentTarget.style.background = "rgba(255,255,255,0.06)"; e.currentTarget.style.color = "rgba(255,255,255,0.7)"; }}
            >
              <LogOut style={{ width: "0.875rem", height: "0.875rem" }} />
              Logout
            </button>
            </>)}
          </div>
        </aside>

        {/* Main area — offset by sidebar width on desktop. In workspace-
            takeover mode the offset stays at the collapsed-rail width so
            the hover overlay doesn't shove content. */}
        <div
          data-print-main=""
          className={`flex-1 flex flex-col overflow-hidden ${isWorkspaceTakeover ? "md:ml-[4rem]" : "md:ml-[15rem]"}`}
          style={{ minWidth: 0 }}
        >
          <header data-print-hide="" className="h-16 border-b border-border bg-card flex items-center px-6 gap-4 shrink-0">
            <Button variant="ghost" size="icon" className="md:hidden" onClick={() => setMobileOpen(true)}>
              <Menu className="w-5 h-5" />
            </Button>
            {user && (
              <div className="flex items-center gap-3 min-w-0">
                {user.profile_picture_url ? (
                  <SignedImage src={user.profile_picture_url} alt={user.first_name || "User"} className="w-10 h-10 rounded-full object-cover shrink-0" />
                ) : (
                  <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center text-sm font-bold text-primary shrink-0">
                    {user.first_name ? user.first_name.substring(0, 1).toUpperCase() : "?"}
                  </div>
                )}
                <div className="hidden sm:block min-w-0">
                  {isCaregiver ? (
                    <>
                      <h2 className="text-lg font-semibold text-foreground truncate">
                        {CAREGIVER_NAV.find(n => n.id === (new URLSearchParams(location.search).get("section") || "overview"))?.label || "Overview"}
                      </h2>
                      <p className="text-xs text-muted-foreground truncate">{caregiverFacility?.name || "Care Home"}</p>
                    </>
                  ) : (
                    <>
                      <h2 className="text-lg font-semibold text-foreground truncate">
                        Welcome back, {user.first_name && user.last_name ? `${user.first_name} ${user.last_name}` : user.first_name || user.last_name || "No Name Set"}!
                      </h2>
                      <p className="text-xs text-muted-foreground truncate hidden lg:block">
                        {functionalRole === "accounting_manager"
                          ? "Here's what's happening in accounting today."
                          : "Here's what's happening with your care homes today."}
                      </p>
                    </>
                  )}
                </div>
              </div>
            )}
            <div className="flex-1" />
            <GlobalSearchBar />
            <ThemeToggle />
          </header>

          <main className="flex-1 overflow-y-auto p-6">
            {user && !canAccess(functionalRole, authUser?.role, location.pathname, additionalRoles, tabAccess) ? (
              <div className="flex flex-col items-center justify-center h-full gap-4 text-center">
                <Shield className="w-16 h-16 text-muted-foreground" />
                <h2 className="text-xl font-semibold text-foreground">Access Denied</h2>
                <p className="text-sm text-muted-foreground max-w-sm">
                  Your role <strong>({displayRoleFor(functionalRole, user?.display_role_label) || "unassigned"})</strong> does not have permission to view this page.
                  Contact your App Manager to request access.
                </p>
              </div>
            ) : (
              <Outlet />
            )}
          </main>
        </div>
      </div>

      <UserProfileModal
        open={profileOpen}
        onOpenChange={setProfileOpen}
        user={user}
        onProfileUpdate={setUser}
      />
      <ImpersonationRouteLogger />
    </>
  );
}

// The AI assistant lives at the layout level so its conversation persists
// across route changes, and it sits inside the Router (useNavigate works for
// co-navigation). The DockedAssistant is a fixed-position overlay rendered as a
// sibling of the shell — it doesn't reflow the page.
export default function Layout() {
  return (
    <SupportNotificationsProvider>
      <SupportAdminNotificationsProvider>
        {/* New inbound email: ONE app-wide Realtime subscription for the whole
            session, so the alert reaches the user on any page (not just the
            Emails page). Mounted here for the same reason the support
            providers are. */}
        <NewEmailNotificationsProvider>
          <AssistantProvider>
            <LayoutShell />
            <NewTaskPopups />
            <DockedAssistant />
          </AssistantProvider>
        </NewEmailNotificationsProvider>
      </SupportAdminNotificationsProvider>
    </SupportNotificationsProvider>
  );
}
