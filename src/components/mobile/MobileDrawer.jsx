import { useMemo, useState } from "react";
import { useOverseerRules } from "@/hooks/useOverseerRules";
import { pageOpen } from "@/lib/overseerAccess";
import ThemeToggle from "@/components/ThemeToggle";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ChevronRight, LogOut, DownloadCloud, Share, Plus, X, Home, Search, LinkIcon } from "lucide-react";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import AlertBadge from "@/components/AlertBadge";
import DeliveryQueueBadge from "@/components/DeliveryQueueBadge";
import TasksNavBadge from "@/components/TasksNavBadge";
import AttendanceAlertsBadge from "@/components/AttendanceAlertsBadge";
import { SupportNavBadge } from "@/components/support/SupportNotificationsProvider";
import { SupportAdminNavBadge } from "@/components/support/SupportAdminNotificationsProvider";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";
import {
  CAREGIVER_NAV,
  CARE_HOME_ROLES,
  buildNavGroups,
  hideNavPath,
  isItemActive,
} from "@/lib/navConfig";
import { WEEKLY_INSURANCE_CHECK_PATH, SECURITY_POLICIES_PATH } from "@/lib/permissions";
import { useSecurityPolicyAccess } from "@/hooks/useSecurityPolicyAccess";
import { useCalendarOpen } from "@/hooks/useCalendarOpen";
import { CALENDAR_PATH } from "@/lib/overseerCalendar";
import { useOverseerAccess } from "@/hooks/useOverseerAccess";
import { useWeeklyInsuranceCheckVisibility } from "@/hooks/useWeeklyInsuranceCheckVisibility";
import { displayRoleFor } from "@/lib/permissions";
import { useFacility } from "@/lib/FacilityContext";
import {
  insertMyHomesGroup,
  activeCareHomeFacilityId,
  filterFacilitiesByName,
  shouldShowMyHomes,
  showPracticeHome,
  isPracticeHomeActive,
  PRACTICE_HOME_LABEL,
  PRACTICE_HOME_PATH,
  MY_HOMES_LABEL,
  MY_HOMES_SEARCH_THRESHOLD,
} from "@/lib/myHomesNav";
import { useMobileDrawer } from "@/contexts/MobileDrawerContext";
import { usePWAInstall } from "@/contexts/PWAInstallContext";
import SignedImage from "@/components/ui/SignedImage";

// Sliding nav drawer for the mobile shell.
// Mounted by Layout in the mobile branch. Opens from the left at 85vw width
// (capped to ~22rem). Backdrop, focus-trap, and Esc-to-close come from the
// shadcn Sheet primitive (Radix Dialog under the hood).
//
// Nav source: the SAME data the desktop sidebar consumes — buildNavGroups()
// from @/lib/navConfig with the user's functionalRole, additionalRoles, and
// tabAccess. Caregiver-role users get the CAREGIVER_NAV section list
// instead, mirroring the desktop CaregiverSidebarNav.
export default function MobileDrawer() {
  const { open, closeDrawer } = useMobileDrawer();
  const location = useLocation();
  const {
    functionalRole,
    additionalRoles = [],
    user: authUser,
    allowedFacilityIds = [],
    actualUser,
    isImpersonating,
    tabAccess = [],
  } = useAuth();
  const { canInstall, isStandalone, isIOS, install } = usePWAInstall();
  const [iosHelpOpen, setIosHelpOpen] = useState(false);

  // "Install App" row visibility:
  //   - Hide when already running as installed PWA.
  //   - Show on Android Chrome (canInstall true) → triggers the stored prompt.
  //   - Show on iOS Safari (isIOS true, not standalone) → opens the iOS
  //     instructions sheet because beforeinstallprompt isn't available there.
  //   - Otherwise hide (desktop, browsers that don't fire the event, etc.).
  const installRowMode = isStandalone
    ? null
    : canInstall
      ? "prompt"
      : isIOS
        ? "ios"
        : null;

  const isCaregiver = CARE_HOME_ROLES.has(functionalRole);
  const { myFacilities } = useFacility();
  // Weekly Insurance Check launch switch (UI only) — same rule as the desktop sidebar.
  const { visible: weeklyInsuranceVisible } = useWeeklyInsuranceCheckVisibility();
  // Security > Policies: shown only to a login the database says can see at least one document.
  const { showMenu: securityPoliciesVisible } = useSecurityPolicyAccess();
  const { open: calendarOpen } = useCalendarOpen();
  const baseNavGroups = useMemo(() => {
    const groups = buildNavGroups(functionalRole, authUser?.role, additionalRoles, tabAccess);
    const withInsurance = weeklyInsuranceVisible ? groups : hideNavPath(groups, WEEKLY_INSURANCE_CHECK_PATH);
    const withSecurity = securityPoliciesVisible ? withInsurance : hideNavPath(withInsurance, SECURITY_POLICIES_PATH);
    // Overseer calendar: hidden for an overseer while her page switch is closed (same rule as the desktop sidebar).
    return calendarOpen ? withSecurity : hideNavPath(withSecurity, CALENDAR_PATH);
  }, [functionalRole, authUser?.role, additionalRoles, tabAccess, weeklyInsuranceVisible, securityPoliciesVisible, calendarOpen]);
  // Inject the data-driven "My Homes" group under Facilities — gated to
  // home_admin / home_director, then scope-driven. Mirrors the desktop sidebar.
  const { access: overseerAccess } = useOverseerAccess({ enabled: functionalRole === "home_overseer" });
  const practiceHome = showPracticeHome(functionalRole, overseerAccess);
  const showMyHomes = shouldShowMyHomes(functionalRole, myFacilities.length, practiceHome);
  const navGroups = useMemo(
    () => (showMyHomes
      ? insertMyHomesGroup(baseNavGroups, { label: MY_HOMES_LABEL, __myHomes: true, items: [] })
      : baseNavGroups),
    [baseNavGroups, showMyHomes],
  );

  const handleLogout = async () => {
    try {
      await base44.auth.logout();
    } catch (error) {
      console.error("Error logging out:", error);
    }
  };

  const handleInstallTap = async () => {
    if (installRowMode === "prompt") {
      // Manual action: do NOT snooze on dismiss. The auto-card's 30-day
      // suppression is intentionally bypassed here so this stays an escape
      // hatch for users who accidentally dismissed it earlier.
      await install();
      closeDrawer();
    } else if (installRowMode === "ios") {
      setIosHelpOpen(true);
    }
  };

  const displayUser = isImpersonating && actualUser ? actualUser : authUser;
  const fullName = displayUser
    ? (displayUser.first_name && displayUser.last_name
        ? `${displayUser.first_name} ${displayUser.last_name}`
        : displayUser.first_name || displayUser.last_name || displayUser.email || "User")
    : "Loading…";
  const initials = displayUser?.first_name
    ? displayUser.first_name.substring(0, 1).toUpperCase()
    : "?";

  // Groups that should default-expand: any group containing the active route,
  // plus My Homes (so the switcher is visible without an extra tap).
  const defaultOpenGroups = useMemo(() => {
    const open = navGroups
      .filter(g => g.label && !g.__myHomes && g.items.some(item => isItemActive(item, location)))
      .map(g => g.label);
    if (showMyHomes) open.push(MY_HOMES_LABEL);
    return open;
  }, [navGroups, location, showMyHomes]);

  return (
    <Sheet open={open} onOpenChange={v => (v ? null : closeDrawer())}>
      <SheetContent
        side="left"
        className="p-0 w-[85vw] max-w-sm flex flex-col gap-0 bg-card"
        style={{
          paddingTop: "env(safe-area-inset-top)",
          paddingBottom: "env(safe-area-inset-bottom)",
        }}
      >
        {/* Header: user identity + facility access summary */}
        <div className="px-4 py-4 border-b border-border flex items-center gap-3">
          {displayUser?.profile_picture_url ? (
            <SignedImage
              src={displayUser.profile_picture_url}
              alt={fullName}
              className="w-11 h-11 rounded-full object-cover shrink-0"
            />
          ) : (
            <div className="w-11 h-11 rounded-full bg-primary/10 flex items-center justify-center text-base font-bold text-primary shrink-0">
              {initials}
            </div>
          )}
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-foreground truncate">{fullName}</p>
            {functionalRole ? (
              <p className="text-xs text-muted-foreground truncate">
                {/* `functionalRole` is the EFFECTIVE role, so it is paired with
                    the effective user's own display-only label override. */}
                {displayRoleFor(functionalRole, authUser?.display_role_label)}
              </p>
            ) : null}
            {(allowedFacilityIds ?? []).length > 1 ? (
              <p className="text-[11px] text-muted-foreground mt-0.5">
                Access to {(allowedFacilityIds ?? []).length} facilities
              </p>
            ) : null}
            {isImpersonating ? (
              <p className="text-[11px] text-amber-600 mt-0.5">Viewing as another user</p>
            ) : null}
          </div>
        </div>

        {/* Nav body */}
        <div className="flex-1 overflow-y-auto mobile-scroll">
          {isCaregiver ? (
            <CaregiverDrawerNav location={location} onNavigate={closeDrawer} />
          ) : (
            <DrawerNavGroups
              groups={navGroups}
              defaultOpenGroups={defaultOpenGroups}
              location={location}
              onNavigate={closeDrawer}
              practiceHome={practiceHome}
            />
          )}
        </div>

        {/* Install App row (manual install path; bypasses the auto-prompt's 30-day snooze) */}
        {installRowMode ? (
          <div className="px-2 pt-2 border-t border-border">
            <button
              type="button"
              onClick={handleInstallTap}
              className="w-full min-h-[44px] flex items-center gap-3 px-3 rounded-md text-sm text-foreground hover:bg-accent/60 transition-colors"
            >
              <DownloadCloud className="w-4 h-4 text-primary shrink-0" />
              <span className="flex-1 text-left">Install app</span>
              {installRowMode === "ios" ? (
                <ChevronRight className="w-3.5 h-3.5 text-muted-foreground/60 shrink-0" />
              ) : null}
            </button>
          </div>
        ) : null}

        {/* Footer */}
        <div className="px-4 py-3 border-t border-border flex items-center justify-between gap-3">
          <span className="flex items-center gap-1">
            <ThemeToggle className="h-9 w-9" />
            <span className="text-[11px] text-muted-foreground">Sacramento Senior Care</span>
          </span>
          <button
            type="button"
            onClick={handleLogout}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground hover:text-primary"
          >
            <LogOut className="w-3.5 h-3.5" />
            Log out
          </button>
        </div>
      </SheetContent>

      <IOSInstallInstructions open={iosHelpOpen} onClose={() => setIosHelpOpen(false)} />
    </Sheet>
  );
}

// iOS Safari install instructions. Shown when the user taps "Install app"
// in the drawer on an iOS device — Safari doesn't fire `beforeinstallprompt`
// so the install gesture has to be initiated from the OS Share menu.
//
// Rendered as a fixed-position overlay above the drawer (z-index higher
// than the Sheet's content). Self-contained dialog; no shadcn primitive
// needed because the drawer's Sheet would consume keyboard focus.
function IOSInstallInstructions({ open, onClose }) {
  if (!open) return null;
  return (
    <div
      role="dialog"
      aria-label="Install on iOS"
      aria-modal="true"
      className="fixed inset-0 z-[60] flex items-end justify-center bg-black/50 p-3"
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm bg-card border border-border rounded-2xl shadow-2xl"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 pt-4 pb-2 border-b border-border flex items-center gap-2">
          <DownloadCloud className="w-4 h-4 text-primary" />
          <h2 className="flex-1 text-sm font-semibold text-foreground">Install on iPhone or iPad</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="h-9 w-9 inline-flex items-center justify-center rounded-md text-muted-foreground hover:bg-accent"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <ol className="px-5 py-4 space-y-3 text-sm text-foreground">
          <li className="flex items-start gap-3">
            <span className="w-6 h-6 rounded-full bg-muted text-xs font-bold text-foreground inline-flex items-center justify-center shrink-0">1</span>
            <div className="flex-1 min-w-0">
              Tap the
              {" "}
              <span className="inline-flex items-center align-middle px-1 py-0.5 mx-0.5 rounded border border-border bg-muted/60">
                <Share className="w-3.5 h-3.5" />
              </span>
              {" "}
              Share button at the bottom of Safari.
            </div>
          </li>
          <li className="flex items-start gap-3">
            <span className="w-6 h-6 rounded-full bg-muted text-xs font-bold text-foreground inline-flex items-center justify-center shrink-0">2</span>
            <div className="flex-1 min-w-0">Scroll down through the share menu.</div>
          </li>
          <li className="flex items-start gap-3">
            <span className="w-6 h-6 rounded-full bg-muted text-xs font-bold text-foreground inline-flex items-center justify-center shrink-0">3</span>
            <div className="flex-1 min-w-0">
              Tap
              {" "}
              <span className="inline-flex items-center align-middle gap-1 px-1.5 py-0.5 mx-0.5 rounded border border-border bg-muted/60 text-xs">
                <Plus className="w-3 h-3" />
                Add to Home Screen
              </span>
              .
            </div>
          </li>
          <li className="flex items-start gap-3">
            <span className="w-6 h-6 rounded-full bg-muted text-xs font-bold text-foreground inline-flex items-center justify-center shrink-0">4</span>
            <div className="flex-1 min-w-0">Confirm by tapping <span className="font-medium">Add</span> in the top right.</div>
          </li>
        </ol>
        <div className="px-5 py-3 border-t border-border">
          <button
            type="button"
            onClick={onClose}
            className="w-full min-h-[44px] rounded-md bg-primary text-primary-foreground text-sm font-medium"
          >
            Got it
          </button>
        </div>
      </div>
    </div>
  );
}

function DrawerNavGroups({ groups, defaultOpenGroups, location, onNavigate, practiceHome = false }) {
  // Render the ungrouped (top-level Dashboard) items first, then accordions
  // for each labelled group. Mirrors the desktop sidebar grouping.
  const ungrouped = groups.find(g => !g.label);
  const labelled = groups.filter(g => g.label);

  return (
    <div className="py-2">
      {ungrouped ? (
        <div className="px-2 mb-2">
          {ungrouped.items.map(item => (
            <DrawerNavItem
              key={item.path}
              item={item}
              active={isItemActive(item, location)}
              onNavigate={onNavigate}
            />
          ))}
        </div>
      ) : null}

      <Accordion
        type="multiple"
        defaultValue={defaultOpenGroups}
        className="px-2"
      >
        {labelled.map(group => (
          group.__myHomes ? (
            <MobileMyHomesAccordion key="my-homes" location={location} onNavigate={onNavigate} practice={practiceHome} />
          ) : (
            <AccordionItem key={group.label} value={group.label} className="border-b-0">
              <AccordionTrigger className="px-2 py-2 hover:no-underline text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                <span className="flex-1 text-left">{group.label}</span>
                {group.label === "Alerts" ? <AlertBadge category={null} showZero={false} /> : null}
              </AccordionTrigger>
              <AccordionContent className="pb-1">
                <div className="border-l-2 border-border ml-2 pl-2">
                  {group.items.map(item => (
                    <DrawerNavItem
                      key={item.path}
                      item={item}
                      active={isItemActive(item, location)}
                      onNavigate={onNavigate}
                    />
                  ))}
                </div>
              </AccordionContent>
            </AccordionItem>
          )
        ))}
      </Accordion>
    </div>
  );
}

// Mobile "My Homes" accordion — data-driven from FacilityContext. Tapping a
// home sets it active and opens its full workspace at /care-home?facility_id=.
function MobileMyHomesAccordion({ location, onNavigate, practice = false }) {
  const navigate = useNavigate();
  const { myFacilities, activeFacilityId, setActiveFacility } = useFacility();
  const [query, setQuery] = useState("");
  const urlFacilityId = activeCareHomeFacilityId(location);
  const showSearch = myFacilities.length > MY_HOMES_SEARCH_THRESHOLD;
  const visible = filterFacilitiesByName(myFacilities, query);

  const onSelect = (id) => {
    setActiveFacility(id);
    navigate(`/care-home?facility_id=${id}`);
    onNavigate?.();
  };

  return (
    <AccordionItem value={MY_HOMES_LABEL} className="border-b-0">
      <AccordionTrigger className="px-2 py-2 hover:no-underline text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
        <span className="flex-1 text-left flex items-center gap-1.5">
          <Home className="w-3.5 h-3.5" />
          My Homes
          <span className="text-muted-foreground/60 font-semibold">({myFacilities.length + (practice ? 1 : 0)})</span>
        </span>
      </AccordionTrigger>
      <AccordionContent className="pb-1">
        <div className="border-l-2 border-border ml-2 pl-2">
          {showSearch ? (
            <div className="flex items-center gap-2 px-2 py-1.5">
              <Search className="w-4 h-4 text-muted-foreground shrink-0" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter homes…"
                className="flex-1 min-w-0 bg-muted/50 border border-border rounded-md px-2 py-1.5 text-sm text-foreground outline-none"
              />
            </div>
          ) : null}
          {practice && (
            <button
              type="button"
              onClick={() => { navigate(PRACTICE_HOME_PATH); onNavigate?.(); }}
              aria-current={isPracticeHomeActive(location) ? "true" : undefined}
              className={`w-full flex items-center gap-3 px-2 py-3 rounded-md min-h-[44px] text-sm text-left transition-colors ${
                isPracticeHomeActive(location) ? "bg-accent text-foreground font-semibold" : "text-foreground/80 hover:bg-accent/60"
              }`}
            >
              <span className="w-1.5 h-1.5 rounded-full shrink-0 bg-muted-foreground/40" />
              <span className="flex-1 truncate">{PRACTICE_HOME_LABEL}</span>
              <ChevronRight className="w-3.5 h-3.5 text-muted-foreground/60 shrink-0" />
            </button>
          )}
          {visible.length === 0 && !(practice && myFacilities.length === 0) ? (
            <p className="text-sm text-muted-foreground italic px-2 py-2">No homes match.</p>
          ) : (
            visible.map((f) => {
              const active = f.id === activeFacilityId || f.id === urlFacilityId;
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => onSelect(f.id)}
                  aria-current={active ? "true" : undefined}
                  className={`w-full flex items-center gap-3 px-2 py-3 rounded-md min-h-[44px] text-sm text-left transition-colors ${
                    active ? "bg-accent text-foreground font-semibold" : "text-foreground/80 hover:bg-accent/60"
                  }`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${active ? "bg-primary" : "bg-muted-foreground/40"}`} />
                  <span className="flex-1 truncate">{f.name}</span>
                  <ChevronRight className="w-3.5 h-3.5 text-muted-foreground/60 shrink-0" />
                </button>
              );
            })
          )}
        </div>
      </AccordionContent>
    </AccordionItem>
  );
}

function DrawerNavItem({ item, active, onNavigate }) {
  const Icon = item.icon;
  return (
    <Link
      to={item.path}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={`flex items-center gap-3 px-2 py-3 rounded-md min-h-[44px] text-sm transition-colors ${
        active
          ? "bg-accent text-foreground font-semibold"
          : "text-foreground/80 hover:bg-accent/60"
      }`}
    >
      <Icon className="w-4 h-4 shrink-0 text-muted-foreground" />
      <span className="flex-1 truncate">{item.label}</span>
      {item.badge ? <AlertBadge category={item.badge === "all" ? null : item.badge} /> : null}
      {item.supportBadge ? <SupportNavBadge /> : null}
      {item.supportBadge ? <SupportAdminNavBadge /> : null}
      {item.deliveryBadge ? <DeliveryQueueBadge deliveryStatus={item.deliveryBadge} /> : null}
      {item.tasksBadge ? <TasksNavBadge /> : null}
      {item.attendanceBadge ? <AttendanceAlertsBadge /> : null}
      <ChevronRight className="w-3.5 h-3.5 text-muted-foreground/60 shrink-0" />
    </Link>
  );
}

function CaregiverDrawerNav({ location, onNavigate }) {
  const { rules: supplyRules } = useOverseerRules();
  const suppliesOpen = pageOpen(supplyRules, "supplies");
  const currentSection = new URLSearchParams(location.search).get("section") || "overview";
  const linksActive = location.pathname.startsWith("/links");
  return (
    <div className="px-2 py-2">
      {/* Links is a top-level ROUTE (not a ?section= of the care-home
          dashboard), and it is granted to every authenticated role — so the
          caregiver drawer, which otherwise only lists sections, surfaces it
          here. Which links this seat actually sees is decided by RLS on
          external_link. */}
      <Link
        to="/links"
        onClick={onNavigate}
        aria-current={linksActive ? "page" : undefined}
        className={`flex items-center gap-3 px-2 py-3 rounded-md min-h-[44px] text-sm transition-colors ${
          linksActive
            ? "bg-accent text-foreground font-semibold"
            : "text-foreground/80 hover:bg-accent/60"
        }`}
      >
        <LinkIcon className="w-4 h-4 shrink-0 text-muted-foreground" />
        <span className="flex-1 truncate">Links</span>
        <ChevronRight className="w-3.5 h-3.5 text-muted-foreground/60 shrink-0" />
      </Link>
      {CAREGIVER_NAV.filter(item => item.id !== "supplies" || suppliesOpen).map(item => {
        const Icon = item.icon;
        const active = currentSection === item.id;
        return (
          <Link
            key={item.id}
            to={`/?section=${item.id}`}
            onClick={onNavigate}
            aria-current={active ? "page" : undefined}
            className={`flex items-center gap-3 px-2 py-3 rounded-md min-h-[44px] text-sm transition-colors ${
              active
                ? "bg-accent text-foreground font-semibold"
                : "text-foreground/80 hover:bg-accent/60"
            }`}
          >
            <Icon className="w-4 h-4 shrink-0 text-muted-foreground" />
            <span className="flex-1 truncate">{item.label}</span>
            <ChevronRight className="w-3.5 h-3.5 text-muted-foreground/60 shrink-0" />
          </Link>
        );
      })}
    </div>
  );
}