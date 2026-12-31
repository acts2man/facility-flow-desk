import { Menu, Bell, Sparkles, ChevronLeft } from "lucide-react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import GlobalSearchBar from "@/components/search/GlobalSearchBar";
import { useAssistant } from "@/components/assistant/AssistantContext";
import { useMyOpenQuestion } from "@/hooks/useMyOpenQuestion";
import { mobilePageTitle, isDetailPath } from "@/lib/mobileTitles";
import AlertBadge from "@/components/AlertBadge";
import { useMobileDrawer } from "@/contexts/MobileDrawerContext";
import { useMobileTitleValue } from "@/contexts/MobileTitleContext";
import { useAuth } from "@/lib/AuthContext";
import { canAccess } from "@/lib/permissions";

// Sticky top bar for the mobile shell.
// Height 56px + env(safe-area-inset-top). Layout reserves this region.
// Left: hamburger (opens MobileDrawer).
// Center: page title from MobileTitleContext (set by individual pages via useMobileTitle).
//        On a detail page (/residents/:id, /leads/:id, ...) the hamburger becomes a Back arrow.
// Center: page title from MobileTitleContext (set by individual pages via useMobileTitle),
//         else the page's menu name (src/lib/mobileTitles.js), so no page shows a blank bar.
// Right: GlobalSearchBar (renders its mobile-icon variant at <md, opening a full-screen overlay)
//        + Ask AI (opens the help assistant full screen; an amber dot when the AI developer
//          has a question for this person) + notifications bell linking to /alerts.
//        The light/dark switch lives in the menu (MobileDrawer) on phones.
export default function MobileTopBar() {
  const { openDrawer } = useMobileDrawer();
  const location = useLocation();
  const navigate = useNavigate();
  const pageTitle = useMobileTitleValue();
  const title = pageTitle || mobilePageTitle(location.pathname);
  const showBack = isDetailPath(location.pathname);
  const { open: openAssistant } = useAssistant();
  // An Administrator Overseer has no Alert Center (owner 2026-12-17): no bell, no company-wide count.
  // The bell links to /alerts, so it shows only for a seat that may open that page (the same check the
  // router makes). A placement agent saw a company-wide count (~250) and "Access Denied" on tap (2026-12-28).
  const { functionalRole, user, additionalRoles, tabAccess } = useAuth();
  const showBell = functionalRole !== "home_overseer"
    && canAccess(functionalRole, user?.role, "/alerts", additionalRoles, tabAccess);
  const { question } = useMyOpenQuestion();

  return (
    <header
      data-print-hide=""
      className="sticky top-0 z-40 border-b border-border bg-card/95 backdrop-blur supports-[backdrop-filter]:bg-card/80"
      style={{ paddingTop: "env(safe-area-inset-top)" }}
    >
      <div className="h-14 flex items-center px-2 gap-1">
        {showBack ? (
          <Button
            variant="ghost"
            size="icon"
            onClick={() => (window.history.length > 1 ? navigate(-1) : navigate("/"))}
            aria-label="Back"
            className="h-11 w-11"
          >
            <ChevronLeft className="w-6 h-6" />
          </Button>
        ) : (
          <Button
            variant="ghost"
            size="icon"
            onClick={openDrawer}
            aria-label="Open navigation"
            className="h-11 w-11"
          >
            <Menu className="w-5 h-5" />
          </Button>
        )}

        <h1 className="flex-1 text-base font-semibold text-foreground truncate px-1">
          {title}
        </h1>

        <GlobalSearchBar />

        <Button
          variant="ghost"
          size="icon"
          onClick={openAssistant}
          aria-label={question ? "Ask AI (the AI developer has a question for you)" : "Ask AI"}
          className="relative h-11 w-11"
        >
          <Sparkles className="w-5 h-5 text-primary" />
          {question ? (
            <span className="absolute top-2 right-2 h-2.5 w-2.5 rounded-full bg-amber-400 ring-2 ring-card" />
          ) : null}
        </Button>

        {showBell && (
        <Link
          to="/alerts"
          aria-label="Alerts"
          className="relative inline-flex items-center justify-center h-11 w-11 rounded-md text-foreground hover:bg-accent transition-colors"
        >
          <Bell className="w-5 h-5" />
          <span className="absolute top-1 right-1 flex items-center">
            <AlertBadge category={null} />
          </span>
        </Link>
        )}
      </div>
    </header>
  );
}
